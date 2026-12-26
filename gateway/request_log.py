"""Recent finished requests, shared by all replicas through a capped Redis stream."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections import deque
from typing import Any

import orjson
from redis.asyncio import Redis
from redis.exceptions import RedisError

from gateway.types import RequestRecord

log = logging.getLogger("gateway")

STREAM = "gateway:requests"
KEEP = 5000  # approximately: Redis trims whole nodes
QUEUE_SIZE = 2000
BATCH_SIZE = 50  # encoding a batch blocks the event loop, so keep it short
FLUSH_SECONDS = 0.25
MAX_BACKOFF_SECONDS = 30
WRITE_TIMEOUT_SECONDS = 5
CLOSE_TIMEOUT_SECONDS = 2
DROP_REPORT_SECONDS = 60

_CURSOR = re.compile(r"([0-9]{1,20})-([0-9]{1,20})")
_START = "0-0"


class RequestLog:
    def __init__(self, redis: Redis) -> None:
        self._redis = redis
        self._queue: deque[bytes] = deque()
        self._wake = asyncio.Event()
        self._closing = asyncio.Event()
        self._writer: asyncio.Task[None] | None = None
        self.dropped = 0
        self._dropped_reported = 0
        self._drop_reported_at = float("-inf")

    def add(self, record: RequestRecord) -> None:
        """Queue a record. Never blocks or fails the request."""
        try:
            data = orjson.dumps(record)
            if len(self._queue) >= QUEUE_SIZE:
                self._queue.popleft()
                self.dropped += 1
            self._queue.append(data)
            self._wake.set()
            if self._writer is None or self._writer.done():
                self._writer = asyncio.get_running_loop().create_task(self._write_forever())
        except Exception:
            self.dropped += 1
            log.exception("could not queue a request record")

    async def read(self, after: str | None, limit: int) -> tuple[list[dict[str, Any]], str]:
        """Records after the cursor, or the latest ones without it. Oldest first, plus a cursor.

        Raises ValueError for a malformed cursor and RedisError when Redis is unavailable.
        """
        if after:
            match = _CURSOR.fullmatch(after)
            if not match or any(int(part) >= 2**64 - 1 for part in match.groups()):
                raise ValueError("malformed cursor")
            entries = await self._redis.xrange(STREAM, min=f"({after}", count=limit)
        else:
            entries = (await self._redis.xrevrange(STREAM, count=limit))[::-1]
        records = [
            {"cursor_id": entry_id.decode(), **orjson.loads(fields[b"record"])}
            for entry_id, fields in entries
        ]
        return records, records[-1]["cursor_id"] if records else after or _START

    async def aclose(self) -> None:
        """Write what is queued, but do not let a stuck Redis hold up the shutdown."""
        self._closing.set()
        self._wake.set()
        try:
            async with asyncio.timeout(CLOSE_TIMEOUT_SECONDS):
                # Requests cancelled by the shutdown may still add records, with a new writer.
                while self._writer and not self._writer.done():
                    await self._writer
        except TimeoutError:
            pass
        except Exception:
            log.exception("request log writer failed")
        if self._queue:
            log.warning("request log closed with %d records unwritten", len(self._queue))

    async def _write_forever(self) -> None:
        failures = 0
        while True:
            if not self._queue:
                if self._closing.is_set():
                    return
                self._wake.clear()
                await self._wake.wait()
                continue
            if failures or len(self._queue) < BATCH_SIZE:
                await self._pause(min(FLUSH_SECONDS * 2**failures, MAX_BACKOFF_SECONDS))
            last_try = self._closing.is_set()
            batch = [self._queue.popleft() for _ in range(min(BATCH_SIZE, len(self._queue)))]
            try:
                async with asyncio.timeout(WRITE_TIMEOUT_SECONDS):
                    await self._write(batch)
            except (RedisError, OSError, TimeoutError) as e:
                self._put_back(batch)
                if not failures:
                    log.warning("request log cannot be written, will keep trying: %r", e)
                failures = min(failures + 1, 10)
                # A write that was under way when closing began still gets one more try.
                if last_try:
                    return
            except asyncio.CancelledError:
                self._put_back(batch)
                raise
            else:
                if failures:
                    log.warning("request log is being written again")
                failures = 0
                self._report_drops()

    async def _write(self, batch: list[bytes]) -> None:
        async with self._redis.pipeline(transaction=False) as pipe:
            for data in batch:
                pipe.xadd(STREAM, {"record": data}, maxlen=KEEP, approximate=True)
            await pipe.execute()

    async def _pause(self, seconds: float) -> None:
        """Sleep, but wake up at once when closing."""
        try:
            await asyncio.wait_for(self._closing.wait(), seconds)
        except TimeoutError:
            pass

    def _put_back(self, batch: list[bytes]) -> None:
        excess = max(0, len(batch) + len(self._queue) - QUEUE_SIZE)
        self.dropped += excess
        self._queue.extendleft(reversed(batch[excess:]))

    def _report_drops(self) -> None:
        now = time.monotonic()
        new = self.dropped - self._dropped_reported
        if new and now - self._drop_reported_at >= DROP_REPORT_SECONDS:
            log.warning("request log dropped %d records", new)
            self._dropped_reported, self._drop_reported_at = self.dropped, now
