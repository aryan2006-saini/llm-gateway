"""End to end over HTTP: real app, real Redis, mocked providers."""

import asyncio
import hashlib
import json
from contextlib import asynccontextmanager

import httpx
import pytest

from gateway.app import create_app
from gateway.config import GatewayConfig, LongPromptConfig
from gateway.limits import Limiter

KEY = "test-key"
AUTH = {"authorization": f"Bearer {KEY}"}
ASK = {"model": "fast", "messages": [{"role": "user", "content": "hi"}], "max_tokens": 100}


def completion(prompt=10, output=20):
    return {
        "id": "c1",
        "object": "chat.completion",
        "created": 1,
        "model": "m",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": "hello"},
                "finish_reason": "stop",
            }
        ],
        "usage": {
            "prompt_tokens": prompt,
            "completion_tokens": output,
            "total_tokens": prompt + output,
        },
    }


def sse(*events, done=True):
    lines = [f"data: {json.dumps(e)}\n\n" for e in events]
    return httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        text="".join(lines) + ("data: [DONE]\n\n" if done else ""),
    )


def text_chunk(text, finish=None):
    choice = {"index": 0, "delta": {"content": text}, "finish_reason": finish}
    return {"id": "c1", "object": "chat.completion.chunk", "model": "m", "choices": [choice]}


USAGE_CHUNK = {
    "id": "c1",
    "object": "chat.completion.chunk",
    "model": "m",
    "choices": [],
    "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
}


def make_config(**team):
    openai = {"type": "openai", "api_key_env": None}
    price = {"model": "m", "input_usd_per_mtok": 1.0, "output_usd_per_mtok": 2.0}
    return GatewayConfig(
        routing={"retries_per_target": 0, "backoff_seconds": 0},
        providers={
            "a": openai | {"base_url": "http://a.test/v1"},
            "b": openai | {"base_url": "http://b.test/v1"},
        },
        models={"fast": [{"provider": "a"} | price, {"provider": "b"} | price], "other": [
            {"provider": "a"} | price
        ]},
        teams=[
            {
                "name": "search",
                "api_key_sha256": hashlib.sha256(KEY.encode()).hexdigest(),
                "monthly_budget_usd": 1,
                "requests_per_minute": 100,
                "tokens_per_minute": 100_000,
                "models": ["fast"],
            }
            | team
        ],
    )


@pytest.fixture
def serve(redis_client):
    @asynccontextmanager
    async def _serve(handler, **team):
        app = create_app(
            make_config(**team), redis=redis_client, transport=httpx.MockTransport(handler)
        )
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://gw", headers=AUTH
            ) as client:
                yield client

    return _serve


class Records(list):
    """Stands in for the request log."""

    closed = False

    def add(self, record):
        assert not self.closed
        self.append(record)

    async def aclose(self):
        self.closed = True


@pytest.fixture
def records(monkeypatch):
    records = Records()
    monkeypatch.setattr("gateway.core.RequestLog", lambda redis: records)
    return records


def tried(record):
    assert all(a.ms >= 0 and a.model == "m" for a in record.attempts)
    return [(a.provider, a.outcome) for a in record.attempts]


def ok(_):
    return httpx.Response(200, json=completion())


def a_is_down(request):
    return httpx.Response(500) if request.url.host == "a.test" else ok(request)


async def spent(client):
    return (await client.get("/v1/usage")).json()


async def test_success_is_charged_at_actual_usage(serve):
    async with serve(ok) as client:
        r = await client.post("/v1/chat/completions", json=ASK)
        assert r.status_code == 200
        assert r.json()["choices"][0]["message"]["content"] == "hello"
        assert r.headers["x-gateway-provider"] == "a"
        usage = await spent(client)
        assert usage["spent_usd"] == pytest.approx((10 * 1 + 20 * 2) / 1e6)
        assert usage["reserved_usd"] == 0


async def test_fails_over_and_reports_who_served(serve):
    async with serve(a_is_down) as client:
        r = await client.post("/v1/chat/completions", json=ASK)
        assert r.status_code == 200
        assert r.headers["x-gateway-provider"] == "b"
        assert r.headers["x-gateway-failed-providers"] == "a"
        metrics = (await client.get("/metrics")).text
        assert "llm_gateway_failover" in metrics
        assert 'team="search"' in metrics


async def test_total_failure_costs_nothing(serve):
    async with serve(lambda _: httpx.Response(500)) as client:
        r = await client.post("/v1/chat/completions", json=ASK)
        assert r.status_code == 503
        assert r.json()["error"]["code"] == "all_providers_failed"
        usage = await spent(client)
        assert usage["spent_usd"] == usage["reserved_usd"] == 0


async def test_callers_own_mistake_is_not_retried_elsewhere(serve):
    hosts = []

    def reject(request):
        hosts.append(request.url.host)
        return httpx.Response(400, json={"error": {"message": "bad temperature"}})

    async with serve(reject) as client:
        r = await client.post("/v1/chat/completions", json=ASK)
        assert r.status_code == 400
        assert "bad temperature" in r.json()["error"]["message"]
        assert hosts == ["a.test"]


async def test_budget_blocks_before_the_provider_is_called(serve):
    def never(_):
        raise AssertionError("provider must not be called")

    async with serve(never, monthly_budget_usd=0.000001) as client:
        r = await client.post("/v1/chat/completions", json=ASK)
        assert r.status_code == 429
        assert r.json()["error"]["code"] == "budget_exceeded"
        assert r.headers["x-should-retry"] == "false"


async def test_rate_limit_has_retry_after(serve):
    async with serve(ok, requests_per_minute=1) as client:
        assert (await client.post("/v1/chat/completions", json=ASK)).status_code == 200
        r = await client.post("/v1/chat/completions", json=ASK)
        assert r.status_code == 429
        assert r.json()["error"]["code"] == "rate_limit_exceeded"
        assert 1 <= int(r.headers["retry-after"]) <= 60


async def test_request_larger_than_the_bucket(serve):
    async with serve(ok, tokens_per_minute=50) as client:
        assert (await client.post("/v1/chat/completions", json=ASK)).status_code == 413


@pytest.mark.parametrize("asked", [True, False])
async def test_stream_is_relayed_and_charged(serve, asked):
    async with serve(lambda _: sse(text_chunk("hel"), text_chunk("lo", "stop"), USAGE_CHUNK)) as c:
        body = ASK | {"stream": True, "stream_options": {"include_usage": asked}}
        r = await c.post("/v1/chat/completions", json=body)
        assert r.headers["content-type"].startswith("text/event-stream")
        events = [line[6:] for line in r.text.splitlines() if line.startswith("data: ")]
        assert events[-1] == "[DONE]"
        chunks = [json.loads(e) for e in events[:-1]]
        text = "".join(ch["choices"][0]["delta"].get("content") or "" for ch in chunks if ch["choices"])
        assert text == "hello"
        assert any(not ch["choices"] for ch in chunks) is asked
        usage = await spent(c)
        assert usage["spent_usd"] == pytest.approx(50 / 1e6)
        assert usage["reserved_usd"] == 0


async def test_broken_stream_reports_error_and_charges_an_estimate(serve):
    async with serve(lambda _: sse(text_chunk("hel"), done=False)) as client:
        r = await client.post("/v1/chat/completions", json=ASK | {"stream": True})
        assert "stream_interrupted" in r.text
        assert "[DONE]" not in r.text
        usage = await spent(client)
        assert usage["spent_usd"] > 0
        assert usage["reserved_usd"] == 0


@pytest.mark.parametrize("stream", [False, True])
async def test_attempts_are_logged(serve, records, stream):
    def answer(request):
        if request.url.host == "a.test":
            return httpx.Response(500)
        return sse(text_chunk("hi"), USAGE_CHUNK) if stream else ok(request)

    async with serve(answer) as client:
        # The breaker opens after five failures; the sixth request skips the provider.
        for _ in range(6):
            r = await client.post("/v1/chat/completions", json=ASK | {"stream": stream})
            assert r.status_code == 200
    assert [tried(r) for r in records] == [
        *[[("a", "error"), ("b", "ok")]] * 5,
        [("a", "circuit_open"), ("b", "ok")],
    ]
    assert {(r.status, r.provider, r.stream) for r in records} == {(200, "b", stream)}


@pytest.mark.parametrize("stream", [False, True])
async def test_attempts_are_logged_when_nobody_answers(serve, records, stream):
    async with serve(lambda _: httpx.Response(429)) as client:
        await client.post("/v1/chat/completions", json=ASK | {"stream": stream})
    [record] = records
    assert tried(record) == [("a", "rate_limited"), ("b", "rate_limited")]
    assert (record.status, record.provider) == (503, None)


async def test_attempts_are_logged_for_rejected_and_broken_requests(serve, records):
    answers = [httpx.Response(400), sse(text_chunk("hel"), done=False)]
    async with serve(lambda _: answers.pop(0)) as client:
        await client.post("/v1/chat/completions", json=ASK)
        await client.post("/v1/chat/completions", json=ASK | {"stream": True})
    rejected, broken = records
    assert tried(rejected) == [("a", "error")]
    assert tried(broken) == [("a", "error")]
    assert broken.error_code == "stream_interrupted"
    assert broken.usage_estimated


async def test_concurrent_requests_keep_their_attempts_apart(serve, records):
    async with serve(a_is_down) as client:
        await asyncio.gather(
            *(client.post("/v1/chat/completions", json=ASK) for _ in range(20))
        )
    assert len(records) == 20
    assert all(len(r.attempts) == 2 and tried(r)[1] == ("b", "ok") for r in records)


async def test_attempts_are_on_the_span_even_when_a_stream_ends_later(serve):
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

    from gateway.tracing import setup_tracing

    async with serve(lambda _: sse(text_chunk("hi"), USAGE_CHUNK)) as client:
        exporter = InMemorySpanExporter()
        setup_tracing(exporter)
        await client.post("/v1/chat/completions", json=ASK | {"stream": True})
        await client.get("/v1/usage")
    [span] = exporter.get_finished_spans()  # one per chat, none for other requests
    assert [e.name for e in span.events] == ["provider.attempt"]


async def test_client_leaving_early_releases_the_hold(redis_client, records):
    """Drives ASGI directly: the client is gone before any body is sent."""
    app = create_app(
        make_config(),
        redis=redis_client,
        transport=httpx.MockTransport(lambda _: sse(text_chunk("hel"), text_chunk("lo"))),
    )
    messages = [
        {"type": "http.request", "body": json.dumps(ASK | {"stream": True}).encode()},
        {"type": "http.disconnect"},
    ]

    async def receive():
        return messages.pop(0) if messages else {"type": "http.disconnect"}

    async def send(_):
        raise OSError("client disconnected")

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/v1/chat/completions",
        "raw_path": b"/v1/chat/completions",
        "query_string": b"",
        "root_path": "",
        "headers": [
            (b"authorization", f"Bearer {KEY}".encode()),
            (b"content-type", b"application/json"),
        ],
        "client": ("127.0.0.1", 1),
        "server": ("gw", 80),
    }
    async with app.router.lifespan_context(app):
        gw = app.state.gateway
        with pytest.raises(Exception):
            await app(scope, receive, send)
        usage = await gw.limiter.usage(gw.config.teams[0])
        assert usage["reserved_usd"] == 0
        assert usage["spent_usd"] > 0
    [record] = records
    assert tried(record) == [("a", "ok")]
    assert record.status == 499


class Streaming:
    """Drives one streaming request over ASGI, as uvicorn would, from a client that can leave."""

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/v1/chat/completions",
        "raw_path": b"/v1/chat/completions",
        "query_string": b"",
        "root_path": "",
        "headers": [(k.encode(), v.encode()) for k, v in AUTH.items()]
        + [(b"content-type", b"application/json")],
        "client": ("127.0.0.1", 1),
        "server": ("gw", 80),
    }

    def __init__(self, app):
        self.body = [{"type": "http.request", "body": json.dumps(ASK | {"stream": True}).encode()}]
        self.left, self.got_output = asyncio.Event(), asyncio.Event()
        self.task = asyncio.create_task(app(self.scope, self.receive, self.send))

    async def receive(self):
        if self.body:
            return self.body.pop()
        await self.left.wait()
        return {"type": "http.disconnect"}

    async def send(self, message):
        if message.get("body"):
            self.got_output.set()


class Stalled(httpx.AsyncByteStream):
    """Sends one chunk and then nothing."""

    closed = False

    async def __aiter__(self):
        yield sse(text_chunk("hel"), done=False).content
        await asyncio.Event().wait()

    async def aclose(self):
        self.closed = True


async def test_client_leaving_a_stalled_stream_closes_the_provider(redis_client, records):
    upstream = Stalled()
    app = create_app(
        make_config(),
        redis=redis_client,
        transport=httpx.MockTransport(lambda _: httpx.Response(200, stream=upstream)),
    )
    async with app.router.lifespan_context(app):
        request = Streaming(app)
        await request.got_output.wait()
        request.left.set()
        await asyncio.wait_for(request.task, 2)
        assert upstream.closed
        assert records[0].status == 499
        gw = app.state.gateway
        usage = await gw.limiter.usage(gw.config.teams[0])
        assert usage["reserved_usd"] == 0 < usage["spent_usd"]


async def test_shutdown_waits_for_cancelled_requests_to_settle(redis_client, records, monkeypatch):
    """Like uvicorn after its graceful timeout: cancel, do not wait, shut down."""
    closed = []
    settled = []
    settle, close = Limiter.settle, type(redis_client).aclose

    async def slow_settle(self, *args):
        await asyncio.sleep(0.1)
        assert not closed
        await settle(self, *args)
        settled.append(args)

    async def close_redis(self, *args, **kwargs):
        closed.append(self)
        await close(self, *args, **kwargs)

    monkeypatch.setattr(Limiter, "settle", slow_settle)
    monkeypatch.setattr(type(redis_client), "aclose", close_redis)
    app = create_app(
        make_config(),
        redis=redis_client,
        transport=httpx.MockTransport(lambda _: httpx.Response(200, stream=Stalled())),
    )
    async with app.router.lifespan_context(app):
        request = Streaming(app)
        await request.got_output.wait()
        request.task.cancel()
    assert closed and len(settled) == len(records) == 1


async def test_shutdown_does_not_wait_forever(redis_client, monkeypatch):
    monkeypatch.setattr("gateway.core.SETTLE_TIMEOUT_SECONDS", 0.05)
    app = create_app(make_config(), redis=redis_client)
    async with asyncio.timeout(2), app.router.lifespan_context(app):
        app.state.gateway.calls.add(object())


@pytest.mark.parametrize("headers", [{"authorization": "Bearer nope"}, {"authorization": KEY}])
async def test_unknown_key(serve, headers):
    async with serve(ok) as client:
        r = await client.post("/v1/chat/completions", json=ASK, headers=headers)
        assert r.status_code == 401


async def test_model_access_is_per_team(serve):
    async with serve(ok) as client:
        r = await client.post("/v1/chat/completions", json=ASK | {"model": "other"})
        assert r.status_code == 404
        ids = [m["id"] for m in (await client.get("/v1/models")).json()["data"]]
        assert ids == ["fast"]


async def test_invalid_body_uses_openai_error_format(serve):
    async with serve(ok) as client:
        r = await client.post("/v1/chat/completions", json={"model": "fast", "messages": []})
        assert r.status_code == 400
        assert r.json()["error"]["code"] == "invalid_request"


async def test_limiter_outage_fails_closed(serve, monkeypatch):
    from redis.exceptions import ConnectionError as RedisDown

    async def down(*_):
        raise RedisDown("down")

    async with serve(ok) as client:
        monkeypatch.setattr("gateway.limits.Limiter.acquire", down)
        r = await client.post("/v1/chat/completions", json=ASK)
        assert r.status_code == 503
        assert r.json()["error"]["code"] == "limiter_unavailable"


def test_long_prompts_use_the_higher_price():
    target = make_config().models["fast"][0].model_copy(
        update={
            "long_prompt": LongPromptConfig(
                above_tokens=1000, input_usd_per_mtok=5, output_usd_per_mtok=10
            )
        }
    ).to_target()
    assert target.cost_nano(1000, 10) == (1000 * 1 + 10 * 2) * 1000
    assert target.cost_nano(1001, 10) == (1001 * 5 + 10 * 10) * 1000
