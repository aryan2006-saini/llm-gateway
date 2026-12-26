"""Runs and their results in Redis, shared by all replicas.

This is the only place where the gateway stores model output: answers to the lab's own test cases.
"""

from __future__ import annotations

import time
from typing import Any

import orjson
from redis.asyncio import Redis

KEEP_RUNS = 50
KEEP_SECONDS = 30 * 86400
LOCK_MS = 30_000  # a replica silent for longer has lost its run

# One hash tag, hence one cluster slot, for all keys.
_PREFIX = "gateway:{evals}"
LOCK = f"{_PREFIX}:lock"  # id of the running run; expires without a heartbeat
INDEX = f"{_PREFIX}:runs"  # zset: run id -> creation time

# Keeps the lock, or takes it back if it only expired. 0: another run has it.
_HEARTBEAT = """
local owner = redis.call('GET', KEYS[1])
if owner and owner ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return 1
"""
_RELEASE = "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('DEL', KEYS[1]) end return 1"

Run = dict[str, Any]


def _run_key(run_id: str) -> str:
    return f"{_PREFIX}:run:{run_id}"  # hash: summary, updated_at, cases, cancel


def _results_key(run_id: str) -> str:
    return f"{_PREFIX}:results:{run_id}"  # hash: number of the request -> result


def _now_ms() -> int:
    return int(time.time() * 1000)


def _text(value: bytes | str | None) -> str | None:
    return value.decode() if isinstance(value, bytes) else value


def _described(summary: bytes | None, updated_at: bytes | None, owner: str | None) -> Run | None:
    """The stored summary, with a run that nobody works on any more marked as interrupted."""
    if summary is None:
        return None
    run: Run = orjson.loads(summary)
    if run["status"] == "running" and run["id"] != owner:
        run["status"] = "interrupted"
        run["finished_at"] = int(updated_at or run["created_at"])
        run["error"] = "The gateway replica that worked on this run is gone."
    return run


class Store:
    def __init__(self, redis: Redis) -> None:
        self._redis = redis

    async def create(self, run: Run, cases: list[dict[str, Any]]) -> bool:
        """False if another run is in progress."""
        if not await self._redis.set(LOCK, run["id"], nx=True, px=LOCK_MS):
            return False
        try:
            old = await self._redis.zrange(INDEX, 0, -KEEP_RUNS)
            async with self._redis.pipeline(transaction=True) as pipe:
                key = _run_key(run["id"])
                fields = {
                    "summary": orjson.dumps(run),
                    "updated_at": _now_ms(),
                    "cases": orjson.dumps(cases),
                }
                pipe.hset(key, mapping=fields)
                pipe.expire(key, KEEP_SECONDS)
                pipe.zadd(INDEX, {run["id"]: run["created_at"]})
                pipe.zremrangebyscore(INDEX, "-inf", _now_ms() - KEEP_SECONDS * 1000)
                for run_id in map(_text, old):
                    pipe.zrem(INDEX, run_id)
                    pipe.delete(_run_key(run_id), _results_key(run_id))
                await pipe.execute()
        except BaseException:
            await self.release(run["id"])
            raise
        return True

    async def save(
        self, run: Run, results: dict[int, dict[str, Any]], *, release: bool = False
    ) -> tuple[bool, bool]:
        """Store progress. Returns whether the run still has the lock, and whether to cancel it.

        Safe to repeat with the same results after a failure.
        """
        key, results_key = _run_key(run["id"]), _results_key(run["id"])
        async with self._redis.pipeline(transaction=True) as pipe:
            if release:
                pipe.eval(_RELEASE, 1, LOCK, run["id"])
            else:
                pipe.eval(_HEARTBEAT, 1, LOCK, run["id"], LOCK_MS)
            pipe.hget(key, "cancel")
            pipe.hset(key, mapping={"summary": orjson.dumps(run), "updated_at": _now_ms()})
            pipe.expire(key, KEEP_SECONDS)
            if results:
                pipe.hset(results_key, mapping={n: orjson.dumps(r) for n, r in results.items()})
                pipe.expire(results_key, KEEP_SECONDS)
            owned, cancel, *_ = await pipe.execute()
        return bool(owned), cancel is not None

    async def release(self, run_id: str) -> None:
        await self._redis.eval(_RELEASE, 1, LOCK, run_id)

    async def request_cancel(self, run_id: str) -> None:
        await self._redis.hset(_run_key(run_id), "cancel", 1)

    async def recent(self) -> tuple[str | None, list[Run]]:
        """The id of the running run, and all summaries, newest first."""
        ids = [_text(i) for i in await self._redis.zrevrange(INDEX, 0, KEEP_RUNS - 1)]
        async with self._redis.pipeline(transaction=True) as pipe:
            pipe.get(LOCK)
            for run_id in ids:
                pipe.hmget(_run_key(run_id), "summary", "updated_at")
            owner, *rows = await pipe.execute()
        owner = _text(owner)
        runs = [run for row in rows if (run := _described(*row, owner))]
        running = next((run["id"] for run in runs if run["status"] == "running"), None)
        return running, runs

    async def summary(self, run_id: str) -> Run | None:
        async with self._redis.pipeline(transaction=True) as pipe:
            pipe.get(LOCK)
            pipe.hmget(_run_key(run_id), "summary", "updated_at")
            owner, row = await pipe.execute()
        return _described(*row, _text(owner))

    async def detail(self, run_id: str) -> Run | None:
        async with self._redis.pipeline(transaction=True) as pipe:
            pipe.get(LOCK)
            pipe.hmget(_run_key(run_id), "summary", "updated_at", "cases")
            pipe.hgetall(_results_key(run_id))
            owner, (summary, updated_at, cases), results = await pipe.execute()
        run = _described(summary, updated_at, _text(owner))
        if run is None:
            return None
        ordered = [orjson.loads(results[n]) for n in sorted(results, key=int)]
        return run | {"cases": orjson.loads(cases), "results": ordered}
