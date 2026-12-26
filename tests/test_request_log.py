import asyncio
import logging
import time

import pytest
import redis.asyncio
from conftest import free_port

from gateway import request_log
from gateway.request_log import STREAM, RequestLog
from gateway.types import Attempt, RequestRecord


def record(n=0, **changes):
    fields = dict(
        id=f"req_{n}",
        at=1_798_300_000_000 + n,
        team="search",
        model="fast",
        stream=False,
        status=200,
        error_code=None,
        provider="a",
        upstream_model="m",
        input_tokens=10,
        output_tokens=20,
        cost_usd=0.00005,
        usage_estimated=False,
        latency_ms=12.5,
        first_token_ms=None,
        attempts=[Attempt("a", "m", "ok", 12.0)],
        trace_id="0" * 32,
    )
    return RequestRecord(**fields | changes)


async def written(redis_client, numbers):
    log = RequestLog(redis_client)
    for n in numbers:
        log.add(record(n))
    await log.aclose()
    return log


def ids(records):
    return [r["id"] for r in records]


@pytest.fixture
async def dead_redis():
    async with redis.asyncio.Redis(port=free_port(), retry=None) as client:
        yield client


@pytest.fixture
def fast_retries(monkeypatch):
    monkeypatch.setattr(request_log, "FLUSH_SECONDS", 0.001)
    monkeypatch.setattr(request_log, "MAX_BACKOFF_SECONDS", 0.005)


async def test_record_survives_the_round_trip(redis_client):
    log = await written(redis_client, [1])
    [got], cursor = await log.read(None, 10)
    assert got.pop("cursor_id") == cursor
    assert got["attempts"] == [{"provider": "a", "model": "m", "outcome": "ok", "ms": 12.0}]
    assert got["cost_usd"] == 0.00005 and got["first_token_ms"] is None
    assert set(got) == set(RequestRecord.__dataclass_fields__)


async def test_background_task_writes_without_close(redis_client):
    log = RequestLog(redis_client)
    log.add(record(1))
    async with asyncio.timeout(3):
        while not await redis_client.xlen(STREAM):
            await asyncio.sleep(0.01)
    log.add(record(2))  # the writer went back to sleep and must wake up again
    await log.aclose()
    assert ids((await log.read(None, 10))[0]) == ["req_1", "req_2"]


async def test_latest_then_only_newer(redis_client):
    log = await written(redis_client, range(5))
    records, cursor = await log.read(None, 3)
    assert ids(records) == ["req_2", "req_3", "req_4"]
    assert await log.read(cursor, 3) == ([], cursor)
    await written(redis_client, range(5, 10))
    records, cursor = await log.read(cursor, 3)
    assert ids(records) == ["req_5", "req_6", "req_7"]
    assert ids((await log.read(cursor, 3))[0]) == ["req_8", "req_9"]


async def test_cursor_of_an_empty_log_works_later(redis_client):
    log = RequestLog(redis_client)
    records, cursor = await log.read(None, 10)
    assert records == []
    await written(redis_client, [1])
    assert ids((await log.read(cursor, 10))[0]) == ["req_1"]


async def test_cursor_older_than_the_log_continues_from_the_oldest(redis_client):
    log = await written(redis_client, range(5))
    [first], _ = await log.read("0-0", 1)
    await redis_client.xtrim(STREAM, maxlen=2, approximate=False)
    assert ids((await log.read(first["cursor_id"], 10))[0]) == ["req_3", "req_4"]


@pytest.mark.parametrize(
    "cursor", ["x", "1", "1-", "-1-0", "1-1 ", "(1-1", "+", f"{2**64}-0", f"1-{2**64 - 1}", "١-0"]
)
async def test_malformed_cursor(redis_client, cursor):
    with pytest.raises(ValueError):
        await RequestLog(redis_client).read(cursor, 10)


async def test_stream_is_capped(redis_client, monkeypatch):
    monkeypatch.setattr(request_log, "KEEP", 300)
    await written(redis_client, range(1500))
    assert 300 <= await redis_client.xlen(STREAM) <= 500


async def test_full_queue_drops_the_oldest(redis_client, monkeypatch, caplog):
    monkeypatch.setattr(request_log, "QUEUE_SIZE", 3)
    log = await written(redis_client, range(5))
    assert log.dropped == 2
    assert ids((await log.read(None, 10))[0]) == ["req_2", "req_3", "req_4"]
    assert "dropped 2 records" in caplog.text


async def test_unserialisable_record_does_not_raise(redis_client):
    log = RequestLog(redis_client)
    log.add(record(1, input_tokens=2**70))
    log.add(record(2))
    await log.aclose()
    assert log.dropped == 1
    assert ids((await log.read(None, 10))[0]) == ["req_2"]


async def test_outage_is_logged_once_and_records_are_kept(
    redis_client, dead_redis, fast_retries, caplog
):
    caplog.set_level(logging.WARNING)
    log = RequestLog(dead_redis)
    for n in range(5):
        log.add(record(n))
        await asyncio.sleep(0.02)
    assert len(caplog.records) == 1
    log._redis = redis_client  # Redis is back
    async with asyncio.timeout(3):
        while await redis_client.xlen(STREAM) < 5:
            await asyncio.sleep(0.01)
    await log.aclose()
    assert ids((await log.read(None, 10))[0]) == [f"req_{n}" for n in range(5)]
    assert [r.message for r in caplog.records][1:] == ["request log is being written again"]


async def test_outage_with_a_full_queue_keeps_the_newest(
    redis_client, dead_redis, fast_retries, monkeypatch
):
    monkeypatch.setattr(request_log, "QUEUE_SIZE", 3)
    log = RequestLog(dead_redis)
    for n in range(8):
        log.add(record(n))
        await asyncio.sleep(0.005)
    log._redis = redis_client
    await log.aclose()
    assert log.dropped == 5
    assert ids((await log.read(None, 10))[0]) == ["req_5", "req_6", "req_7"]


async def test_write_failing_as_the_log_closes_is_tried_once_more(redis_client, monkeypatch):
    log = RequestLog(redis_client)
    write, under_way = log._write, asyncio.Event()

    async def fail_first(batch):
        monkeypatch.setattr(log, "_write", write)
        under_way.set()
        await log._closing.wait()
        raise ConnectionError("lost")

    monkeypatch.setattr(log, "_write", fail_first)
    log.add(record(1))
    await under_way.wait()
    await log.aclose()
    assert ids((await log.read(None, 10))[0]) == ["req_1"]


async def test_close_does_not_wait_for_a_stuck_redis(redis_client, monkeypatch, caplog):
    monkeypatch.setattr(request_log, "CLOSE_TIMEOUT_SECONDS", 0.05)
    log = RequestLog(redis_client)
    monkeypatch.setattr(log, "_write", lambda batch: asyncio.sleep(60))
    log.add(record())
    started = time.monotonic()
    await log.aclose()
    assert time.monotonic() - started < 1
    assert "1 records unwritten" in caplog.text


async def test_record_added_while_closing_is_written(redis_client):
    log = RequestLog(redis_client)
    log.add(record(1))
    log._writer.add_done_callback(lambda _: log.add(record(2)))
    await log.aclose()
    assert ids((await log.read(None, 10))[0]) == ["req_1", "req_2"]


async def test_close_without_records(redis_client):
    await RequestLog(redis_client).aclose()
