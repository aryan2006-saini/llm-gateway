"""Measures the gateway's own overhead: the real app and a real Redis, with providers in memory.

    .venv/bin/python dev/bench.py --redis redis://127.0.0.1:6380/9

The Redis database must be empty. It is flushed afterwards; other databases are not touched.
Requests call the app directly, so no HTTP server or network is included.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import statistics
import sys
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import httpx  # noqa: E402
import uvloop  # noqa: E402
from redis.asyncio import Redis  # noqa: E402

from gateway.app import create_app  # noqa: E402
from gateway.config import TeamConfig, load_config  # noqa: E402

KEY = "demo-search"  # a public key from config.demo.yaml
EVENTS = 300
USAGE = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
MESSAGE = {"role": "assistant", "content": "hi"}
COMPLETION = {
    "id": "c",
    "object": "chat.completion",
    "created": 1,
    "model": "m",
    "choices": [{"index": 0, "message": MESSAGE, "finish_reason": "stop"}],
    "usage": USAGE,
}
CHUNK = {
    "id": "c",
    "object": "chat.completion.chunk",
    "created": 1,
    "model": "m",
    "choices": [{"index": 0, "delta": {"content": "word "}, "finish_reason": None}],
}


def event(data: dict) -> bytes:
    return b"data: " + json.dumps(data).encode() + b"\n\n"


STREAM = [event(CHUNK)] * EVENTS + [
    event({"id": "c", "choices": [], "usage": USAGE}),
    b"data: [DONE]\n\n",
]


async def one_by_one() -> AsyncIterator[bytes]:
    for data in STREAM:
        await asyncio.sleep(0)  # each event is a separate network read
        yield data


def provider(request: httpx.Request) -> httpx.Response:
    if b'"stream":true' not in request.content:
        return httpx.Response(200, json=COMPLETION)
    content = one_by_one() if b"one-by-one" in request.content else b"".join(STREAM)
    return httpx.Response(200, content=content, headers={"content-type": "text/event-stream"})


def chat(text: str, stream: bool) -> bytes:
    body = {"model": "fast", "stream": stream, "messages": [{"role": "user", "content": text}]}
    return json.dumps(body).encode()


async def request(app, method: str, path: str, body: bytes = b"") -> None:
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},  # what uvicorn announces
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [
            (b"authorization", f"Bearer {KEY}".encode()),
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode()),
        ],
        "client": ("127.0.0.1", 1),
        "server": ("gateway", 80),
    }
    unread = [{"type": "http.request", "body": body, "more_body": False}]
    connected = asyncio.Event()  # never set: the client stays until the answer is complete
    status, last = 0, b""

    async def receive() -> dict:
        if not unread:
            await connected.wait()
        return unread.pop()

    async def send(message: dict) -> None:
        nonlocal status, last
        if message["type"] == "http.response.start":
            status = message["status"]
        else:
            last = message["body"] or last

    await app(scope, receive, send)
    if status != 200 or (b'"stream": true' in body and not last.endswith(b"data: [DONE]\n\n")):
        raise SystemExit(f"{path} answered {status}: {last[:300]!r}")


async def timed(n: int, concurrency: int, call: Callable[[], Awaitable[None]]) -> list[float]:
    """Requests per second, p50 and p99 in ms."""
    latencies = []
    left = iter(range(n))

    async def worker() -> None:
        for _ in left:
            started = time.perf_counter()
            await call()
            latencies.append((time.perf_counter() - started) * 1000)

    started = time.perf_counter()
    await asyncio.gather(*(worker() for _ in range(concurrency)))
    seconds = time.perf_counter() - started
    latencies.sort()
    return [n / seconds, latencies[n // 2], latencies[int(n * 0.99)]]


async def run(redis_url: str, repeats: int) -> dict[str, list[list[float]]]:
    async with Redis.from_url(redis_url) as redis:
        if await redis.dbsize():
            raise SystemExit(f"{redis_url} is not empty; choose an unused database number")

        config = load_config(ROOT / "config.demo.yaml")
        config.redis_url = redis_url
        config.teams += [
            TeamConfig(
                name=f"team-{i}",
                api_key_sha256=f"{i:064x}",
                monthly_budget_usd=1,
                requests_per_minute=1,
                tokens_per_minute=1,
            )
            for i in range(20 - len(config.teams))
        ]
        team = config.teams[0]
        team.requests_per_minute = team.tokens_per_minute = 10**9
        team.monthly_budget_usd = 100_000

        app = create_app(config, transport=httpx.MockTransport(provider))
        path = "/v1/chat/completions"
        small, large = chat("hello", False), chat("x" * 200_000, False)
        burst, trickle = chat("hello", True), chat("one-by-one", True)

        def post(body: bytes) -> Callable[[], Awaitable[None]]:
            return lambda: request(app, "POST", path, body)

        async def hold() -> None:
            limiter = app.state.gateway.limiter
            await limiter.settle(await limiter.acquire(team, 10, 10), 1, 1)

        cases = {
            "JSON, 1 at a time": (800, 1, post(small)),
            "JSON, 50 concurrent": (2000, 50, post(small)),
            "JSON, 200 KB prompt": (400, 1, post(large)),
            f"Stream, {EVENTS} events in one read": (300, 1, post(burst)),
            f"Stream, {EVENTS} events in one read, 20 conc.": (400, 20, post(burst)),
            f"Stream, {EVENTS} reads": (200, 1, post(trickle)),
            f"Stream, {EVENTS} reads, 20 conc.": (300, 20, post(trickle)),
            "Hold and settle": (1000, 1, hold),
            "/metrics, 20 teams": (300, 1, lambda: request(app, "GET", "/metrics")),
        }
        try:
            async with app.router.lifespan_context(app):
                await timed(300, 10, post(small))
                results: dict[str, list[list[float]]] = {name: [] for name in cases}
                for _ in range(repeats):
                    for name, case in cases.items():
                        await asyncio.sleep(0.5)  # the request log is still writing the last case
                        results[name].append(await timed(*case))
        finally:
            await redis.flushdb()
        return results


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--redis", default="redis://127.0.0.1:6380/9", help="an empty database")
    parser.add_argument("--repeats", type=int, default=5)
    parser.add_argument("--loop", choices=("uvloop", "asyncio"), default="uvloop")
    parser.add_argument("--json", action="store_true", help="print every repeat as JSON")
    args = parser.parse_args()

    os.environ.pop("OTEL_EXPORTER_OTLP_ENDPOINT", None)
    logging.disable()
    factory = uvloop.new_event_loop if args.loop == "uvloop" else None
    with asyncio.Runner(loop_factory=factory) as runner:
        results = runner.run(run(args.redis, args.repeats))

    if args.json:
        print(json.dumps(results))
        return
    print(f"{'':44}{'median':>10}{'best':>10}{'p50':>10}{'p99':>10}")
    for name, repeats in results.items():
        rates, p50, p99 = zip(*repeats)
        print(
            f"{name:44}{statistics.median(rates):8,.0f}/s{max(rates):8,.0f}/s"
            f"{statistics.median(p50):8.2f}ms{statistics.median(p99):8.2f}ms"
        )


if __name__ == "__main__":
    main()
