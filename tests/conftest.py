"""Tests run against a real Redis, because the limiter's logic lives in Lua scripts."""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import time
from collections.abc import AsyncIterator, Iterator
from pathlib import Path

import pytest
import redis
import redis.asyncio

LOCAL_BUILD = Path(__file__).parent.parent / ".tools/redis/src/redis-server"


def find_redis_server() -> str | None:
    if path := os.environ.get("REDIS_SERVER"):
        return path
    return str(LOCAL_BUILD) if LOCAL_BUILD.is_file() else shutil.which("redis-server")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_until_ready(url: str, process: subprocess.Popen[bytes], log: Path) -> None:
    deadline = time.monotonic() + 10
    with redis.Redis.from_url(url) as client:
        while process.poll() is None and time.monotonic() < deadline:
            try:
                client.ping()
                return
            except redis.ConnectionError:
                time.sleep(0.02)
    raise RuntimeError(f"redis-server did not start:\n{log.read_text()}")


@pytest.fixture(scope="session")
def redis_url(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    binary = find_redis_server()
    if binary is None:
        url = os.environ.get("REDIS_URL")
        if not url:
            pytest.skip("no redis-server binary found; set REDIS_SERVER or REDIS_URL")
        with redis.Redis.from_url(url) as client:
            if client.dbsize():  # the tests flush it
                pytest.skip("the database at REDIS_URL is not empty; use a dedicated one")
        yield url
        return

    data_dir = tmp_path_factory.mktemp("redis")
    port = free_port()
    args = ["--port", str(port), "--bind", "127.0.0.1", "--dir", str(data_dir)]
    args += ["--save", "", "--appendonly", "no"]
    log = data_dir / "redis.log"
    with log.open("wb") as out:
        process = subprocess.Popen([binary, *args], stdout=out, stderr=subprocess.STDOUT)
    try:
        url = f"redis://127.0.0.1:{port}/0"
        wait_until_ready(url, process, log)
        yield url
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


@pytest.fixture
async def redis_client(redis_url: str) -> AsyncIterator[redis.asyncio.Redis]:
    # The default pool raises once 100 connections are busy; this one queues.
    pool = redis.asyncio.BlockingConnectionPool.from_url(redis_url, max_connections=50)
    async with redis.asyncio.Redis.from_pool(pool) as client:
        await client.flushdb()
        yield client
