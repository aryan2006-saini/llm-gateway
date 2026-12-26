import json
from email.utils import formatdate
from time import time

import httpx
import pytest

from gateway.config import GatewayConfig, load_config
from gateway.providers import build_providers
from gateway.types import ProviderError

HELLO = {"model": "alias", "messages": [{"role": "user", "content": "hi"}]}
TOOL = {
    "type": "function",
    "function": {
        "name": "weather",
        "description": "Look up weather",
        "parameters": {"type": "object", "properties": {"city": {"type": "string"}}},
    },
}
CALL = {
    "id": "call_1",
    "type": "function",
    "function": {"name": "weather", "arguments": '{"city": "Pune"}'},
}
PNG = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}
OPENAI_OK = {
    "id": "x",
    "object": "chat.completion",
    "choices": [
        {"index": 0, "message": {"role": "assistant", "content": "hey"}, "finish_reason": "stop"}
    ],
    "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
}
ANTHROPIC_OK = {
    "id": "msg_1",
    "content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": "hey"}],
    "stop_reason": "end_turn",
    "usage": {"input_tokens": 3, "output_tokens": 2},
}
OLLAMA_OK = {
    "message": {"role": "assistant", "content": "hey"},
    "done": True,
    "done_reason": "stop",
    "prompt_eval_count": 3,
    "eval_count": 2,
}
OK = {"openai": OPENAI_OK, "anthropic": ANTHROPIC_OK, "ollama": OLLAMA_OK}
MODELS = {"openai": "gpt-test", "anthropic": "claude-haiku-5-5", "ollama": "qwen3"}
ALL = pytest.mark.parametrize("name", list(OK))


@pytest.fixture(autouse=True)
def keys(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "openai-secret")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "anthropic-secret")


class Upstream:
    """Answers every request the same way and remembers what it was sent."""

    def __init__(self, name, answer):
        self.answer = answer
        self.request = None
        config = GatewayConfig.model_validate(
            {
                "providers": {
                    "openai": {
                        "type": "openai",
                        "base_url": "https://api.openai.com/v1",
                        "api_key_env": "OPENAI_API_KEY",
                    },
                    "anthropic": {
                        "type": "anthropic",
                        "base_url": "https://api.anthropic.com",
                        "api_key_env": "ANTHROPIC_API_KEY",
                    },
                    "ollama": {"type": "ollama", "base_url": "http://localhost:11434/"},
                },
                "models": {},
                "teams": [],
            }
        )
        self.provider = build_providers(config, httpx.MockTransport(self.handle))[name]
        self.model = MODELS[name]

    def handle(self, request):
        self.request = request
        if isinstance(self.answer, Exception):
            raise self.answer
        if isinstance(self.answer, httpx.Response):
            return self.answer
        if isinstance(self.answer, bytes):
            return httpx.Response(200, content=self.answer)
        return httpx.Response(200, json=self.answer)

    @property
    def sent(self):
        return json.loads(self.request.content)

    async def complete(self, model=None, **body):
        return await self.provider.complete(model or self.model, HELLO | body)

    async def stream(self, model=None, **body):
        return [c async for c in self.provider.stream(model or self.model, HELLO | body)]


def sse(*events):
    return b"".join(
        b"data: " + (e if isinstance(e, bytes) else json.dumps(e, ensure_ascii=False).encode())
        + b"\n\n"
        for e in events
    )


def ndjson(*events):
    return b"".join(json.dumps(e).encode() + b"\n" for e in events)


def text_of(chunks):
    return "".join(c["choices"][0]["delta"].get("content") or "" for c in chunks if c["choices"])


# Every provider


@ALL
async def test_complete(name):
    upstream = Upstream(name, OK[name])
    response = await upstream.complete()
    assert response["object"] == "chat.completion"
    assert response["choices"][0]["message"]["content"] == "hey"
    assert response["choices"][0]["finish_reason"] == "stop"
    assert response["usage"]["prompt_tokens"] == 3
    assert response["usage"]["completion_tokens"] == 2
    assert response["usage"]["total_tokens"] == 5
    assert upstream.sent["model"] == upstream.model
    assert upstream.sent["stream"] is False


async def test_endpoints_and_auth():
    seen = {}
    for name in OK:
        upstream = Upstream(name, OK[name])
        await upstream.complete()
        seen[name] = upstream.request
    assert str(seen["openai"].url) == "https://api.openai.com/v1/chat/completions"
    assert seen["openai"].headers["authorization"] == "Bearer openai-secret"
    assert str(seen["anthropic"].url) == "https://api.anthropic.com/v1/messages"
    assert seen["anthropic"].headers["x-api-key"] == "anthropic-secret"
    assert seen["anthropic"].headers["anthropic-version"] == "2026-10-21"
    assert str(seen["ollama"].url) == "http://localhost:11434/api/chat"
    assert "authorization" not in seen["ollama"].headers


@ALL
@pytest.mark.parametrize("streaming", [False, True])
@pytest.mark.parametrize(
    ("status", "retryable"),
    [(s, False) for s in (400, 413, 422)]
    + [(s, True) for s in (401, 403, 404, 408, 409, 429, 500, 503, 529)],
)
async def test_status_errors(name, streaming, status, retryable):
    answer = httpx.Response(status, json={"error": {"message": "nope"}})
    upstream = Upstream(name, answer)
    with pytest.raises(ProviderError) as caught:
        await (upstream.stream() if streaming else upstream.complete())
    assert (caught.value.provider, caught.value.status) == (name, status)
    assert caught.value.retryable is retryable


@ALL
@pytest.mark.parametrize("streaming", [False, True])
@pytest.mark.parametrize(
    ("failure", "status"),
    [(httpx.ConnectError("x"), None), (httpx.ReadTimeout("x"), 504), (b"<html>", 502)],
)
async def test_transport_failures_are_retryable(name, streaming, failure, status):
    upstream = Upstream(name, failure)
    with pytest.raises(ProviderError) as caught:
        await (upstream.stream() if streaming else upstream.complete())
    assert caught.value.retryable
    assert caught.value.status == status


@ALL
@pytest.mark.parametrize("answer", [{}, [], {"choices": [], "content": None, "message": 1}])
async def test_unexpected_json_is_a_provider_error(name, answer):
    with pytest.raises(ProviderError) as caught:
        await Upstream(name, httpx.Response(200, json=answer)).complete()
    assert (caught.value.status, caught.value.retryable) == (502, True)


@pytest.mark.parametrize("name", ["anthropic", "ollama"])
async def test_malformed_request_is_the_callers_fault(name):
    upstream = Upstream(name, OK[name])
    with pytest.raises(ProviderError) as caught:
        await upstream.complete(messages=[{"content": "no role"}])
    assert (caught.value.status, caught.value.retryable) == (400, False)
    assert upstream.request is None


@pytest.mark.parametrize(
    ("value", "low", "high"),
    [
        ("7", 7, 7),
        (formatdate(time() + 60, usegmt=True), 50, 61),
        (formatdate(0, usegmt=True), 0, 0),
        ("soon", None, None),
        ("nan", None, None),
    ],
)
async def test_retry_after(value, low, high):
    answer = httpx.Response(429, headers={"retry-after": value})
    with pytest.raises(ProviderError) as caught:
        await Upstream("openai", answer).complete()
    if low is None:
        assert caught.value.retry_after is None
    else:
        assert low <= caught.value.retry_after <= high


@pytest.mark.parametrize("status", [400, 401, 500])
async def test_keys_never_appear_in_messages(status):
    answer = httpx.Response(status, json={"error": {"message": "bad key openai-secret"}})
    with pytest.raises(ProviderError) as caught:
        await Upstream("openai", answer).complete()
    assert "openai-secret" not in caught.value.message


@pytest.mark.parametrize("key", [None, "", "bad\nkey", "schlüssel"])
async def test_unusable_key_fails_when_called(monkeypatch, key):
    upstream = Upstream("openai", OPENAI_OK)
    if key is None:
        monkeypatch.delenv("OPENAI_API_KEY")
    else:
        monkeypatch.setenv("OPENAI_API_KEY", key)
    with pytest.raises(ProviderError) as caught:
        await upstream.complete()
    assert (caught.value.status, caught.value.retryable) == (401, True)
    assert upstream.request is None
    assert not key or key not in caught.value.message


def test_example_config_loads():
    config = load_config("config.example.yaml")
    assert set(build_providers(config)) == {"openai", "anthropic", "ollama"}
    assert [t.provider for t in config.models["smart"]] == ["openai", "anthropic", "ollama"]


# OpenAI


async def test_openai_translates_the_token_limit_and_keeps_the_rest():
    upstream = Upstream("openai", OPENAI_OK)
    await upstream.complete(max_tokens=9, temperature=0.2, n=1, user=None)
    assert upstream.sent == {
        "model": "gpt-test",
        "stream": False,
        "messages": HELLO["messages"],
        "max_completion_tokens": 9,
        "temperature": 0.2,
    }


async def test_openai_gpt6_restrictions():
    upstream = Upstream("openai", OPENAI_OK)
    await upstream.complete("gpt-6-luna", temperature=0.2, top_p=0.5)
    assert not {"temperature", "top_p", "reasoning_effort"} & upstream.sent.keys()
    await upstream.complete("gpt-6-luna", temperature=0.2, tools=[TOOL])
    assert (upstream.sent["reasoning_effort"], upstream.sent["temperature"]) == ("none", 0.2)
    with pytest.raises(ProviderError) as caught:
        await upstream.complete("gpt-6-luna", stop="END")
    assert caught.value.retryable  # Other targets do support it.


async def test_openai_stream():
    first = {"id": "x", "choices": [{"index": 0, "delta": {"content": "a\u2028b"}}], "usage": None}
    usage = {"id": "x", "choices": [], "usage": OPENAI_OK["usage"]}
    upstream = Upstream("openai", sse(first, usage, b"[DONE]"))
    chunks = await upstream.stream(stream_options={"include_usage": False})
    assert text_of(chunks) == "a\u2028b"
    assert chunks[-1] == usage
    assert upstream.sent["stream"] is True
    assert upstream.sent["stream_options"] == {"include_usage": True}


@pytest.mark.parametrize("tail", [(), ({"error": {"message": "died"}},), (b"{oops",)])
async def test_openai_stream_failure_after_output(tail):
    first = {"id": "x", "choices": [{"index": 0, "delta": {"content": "a"}}]}
    stream = Upstream("openai", sse(first, *tail)).provider.stream("m", HELLO)
    assert text_of([await anext(stream)]) == "a"
    with pytest.raises(ProviderError) as caught:
        await anext(stream)
    assert caught.value.retryable


# Anthropic


async def test_anthropic_request():
    upstream = Upstream("anthropic", ANTHROPIC_OK)
    await upstream.complete(
        max_tokens=50,
        temperature=0.1,
        stop="END",
        reasoning_effort="high",
        response_format={"type": "json_schema", "json_schema": {"name": "x", "schema": {"a": 1}}},
        messages=[
            {"role": "system", "content": "Be kind."},
            {"role": "developer", "content": [{"type": "text", "text": "Be brief."}]},
            {"role": "user", "content": [{"type": "text", "text": "look"}, PNG]},
        ],
    )
    assert upstream.sent == {
        "model": "claude-haiku-5-5",
        "stream": False,
        "max_tokens": 50,
        "stop_sequences": ["END"],
        "system": "Be kind.\n\nBe brief.",
        "output_config": {
            "effort": "high",
            "format": {"type": "json_schema", "schema": {"a": 1}},
        },
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "look"},
                    {
                        "type": "image",
                        "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"},
                    },
                ],
            }
        ],
    }


async def test_anthropic_remote_image():
    upstream = Upstream("anthropic", ANTHROPIC_OK)
    part = {"type": "image_url", "image_url": {"url": "https://example.com/a.png"}}
    await upstream.complete(messages=[{"role": "user", "content": [part]}])
    source = upstream.sent["messages"][0]["content"][0]["source"]
    assert source == {"type": "url", "url": "https://example.com/a.png"}


async def test_anthropic_groups_parallel_tool_results():
    second = CALL | {"id": "call_2"}
    upstream = Upstream("anthropic", ANTHROPIC_OK)
    await upstream.complete(
        tools=[TOOL],
        messages=[
            {"role": "user", "content": "weather?"},
            {"role": "assistant", "content": "", "tool_calls": [CALL, second]},
            {"role": "tool", "tool_call_id": "call_1", "content": "sunny"},
            {"role": "tool", "tool_call_id": "call_2", "content": ""},
            {"role": "user", "content": "thanks"},
        ],
    )
    _, assistant, user = upstream.sent["messages"]
    use = {"type": "tool_use", "name": "weather", "input": {"city": "Pune"}}
    assert assistant["content"] == [use | {"id": "call_1"}, use | {"id": "call_2"}]
    sunny = [{"type": "text", "text": "sunny"}]
    assert user["content"] == [
        {"type": "tool_result", "tool_use_id": "call_1", "content": sunny},
        {"type": "tool_result", "tool_use_id": "call_2"},
        {"type": "text", "text": "thanks"},
    ]
    assert upstream.sent["tools"] == [
        {
            "name": "weather",
            "description": "Look up weather",
            "input_schema": TOOL["function"]["parameters"],
        }
    ]


NAMED = {"type": "function", "function": {"name": "weather"}}


@pytest.mark.parametrize(
    ("model", "choice", "expected", "instructed"),
    [
        ("claude-haiku-5-5", None, {"type": "auto"}, False),
        ("claude-haiku-5-5", "none", {"type": "none"}, False),
        ("claude-haiku-5-5", "required", {"type": "any"}, False),
        ("claude-haiku-5-5", NAMED, {"type": "tool", "name": "weather"}, False),
        ("claude-opus-5-6", "required", {"type": "auto"}, True),
        ("claude-opus-5-6", NAMED, {"type": "auto"}, True),
    ],
)
async def test_anthropic_tool_choice(model, choice, expected, instructed):
    upstream = Upstream("anthropic", ANTHROPIC_OK)
    await upstream.complete(model, tools=[TOOL], tool_choice=choice)
    assert upstream.sent["tool_choice"] == expected
    assert ("system" in upstream.sent) is instructed


async def test_anthropic_serial_tool_calls():
    upstream = Upstream("anthropic", ANTHROPIC_OK)
    await upstream.complete(tools=[TOOL], parallel_tool_calls=False)
    assert upstream.sent["tool_choice"] == {"type": "auto", "disable_parallel_tool_use": True}


async def test_anthropic_tool_call_and_cached_usage():
    answer = ANTHROPIC_OK | {
        "content": [
            {"type": "tool_use", "id": "toolu_1", "name": "weather", "input": {"city": "Pune"}}
        ],
        "stop_reason": "tool_use",
        "usage": {
            "input_tokens": 1,
            "cache_read_input_tokens": 10,
            "cache_creation_input_tokens": 100,
            "output_tokens": 5,
        },
    }
    response = await Upstream("anthropic", answer).complete(tools=[TOOL])
    choice = response["choices"][0]
    assert choice["finish_reason"] == "tool_calls"
    assert choice["message"]["content"] is None
    call = choice["message"]["tool_calls"][0]
    assert (call["id"], call["function"]["name"]) == ("toolu_1", "weather")
    assert json.loads(call["function"]["arguments"]) == {"city": "Pune"}
    assert response["usage"]["prompt_tokens"] == 111
    assert response["usage"]["prompt_tokens_details"] == {"cached_tokens": 10}


@pytest.mark.parametrize(
    ("reason", "finish"),
    [("stop_sequence", "stop"), ("max_tokens", "length"), ("refusal", "content_filter")],
)
async def test_anthropic_stop_reasons(reason, finish):
    response = await Upstream("anthropic", ANTHROPIC_OK | {"stop_reason": reason}).complete()
    assert response["choices"][0]["finish_reason"] == finish


async def test_anthropic_schema_failure_is_retryable():
    answer = ANTHROPIC_OK | {"stop_reason": "schema_enforcement_failed"}
    with pytest.raises(ProviderError) as caught:
        await Upstream("anthropic", answer).complete()
    assert caught.value.retryable


START = {
    "type": "message_start",
    "message": {
        "id": "msg_1",
        "usage": {"input_tokens": 4, "cache_read_input_tokens": 6, "output_tokens": 1},
    },
}


def block(index, content, *deltas):
    yield {"type": "content_block_start", "index": index, "content_block": content}
    for delta in deltas:
        yield {"type": "content_block_delta", "index": index, "delta": delta}
    yield {"type": "content_block_stop", "index": index}


async def test_anthropic_stream():
    tool = {"type": "tool_use", "id": "toolu_1", "name": "weather", "input": {}}
    events = [
        START,
        {"type": "ping"},
        *block(0, {"type": "thinking"}, {"type": "signature_delta", "signature": "s"}),
        *block(1, {"type": "text", "text": ""}, {"type": "text_delta", "text": "hey"}),
        *block(
            2,
            tool,
            {"type": "input_json_delta", "partial_json": '{"city":'},
            {"type": "input_json_delta", "partial_json": '"Pune"}'},
        ),
        {
            "type": "message_delta",
            "delta": {"stop_reason": "tool_use"},
            "usage": {"output_tokens": 20},
        },
        {"type": "message_stop"},
    ]
    chunks = await Upstream("anthropic", sse(*events)).stream()
    assert chunks[0]["choices"][0]["delta"] == {"role": "assistant", "content": "hey"}
    calls = [
        call
        for c in chunks[:-1]
        for call in c["choices"][0]["delta"].get("tool_calls", [])
    ]
    assert (calls[0]["index"], calls[0]["id"]) == (0, "toolu_1")
    assert "".join(c["function"]["arguments"] for c in calls) == '{"city":"Pune"}'
    assert chunks[-2]["choices"][0]["finish_reason"] == "tool_calls"
    assert chunks[-1]["choices"] == []
    assert chunks[-1]["usage"]["prompt_tokens"] == 10
    assert chunks[-1]["usage"]["completion_tokens"] == 20


async def test_anthropic_stream_error_before_output_yields_nothing():
    overloaded = {"type": "error", "error": {"type": "overloaded_error", "message": "busy"}}
    stream = Upstream("anthropic", sse(START, overloaded)).provider.stream("m", HELLO)
    with pytest.raises(ProviderError) as caught:
        await anext(stream)
    assert (caught.value.status, caught.value.retryable) == (529, True)


async def test_anthropic_truncated_stream():
    with pytest.raises(ProviderError, match="ended early"):
        await Upstream("anthropic", sse(START)).stream()


# Ollama


async def test_ollama_request():
    upstream = Upstream("ollama", OLLAMA_OK)
    await upstream.complete(
        max_tokens=50,
        temperature=0,
        stop=["END"],
        response_format={"type": "json_object"},
        tools=[TOOL],
        messages=[
            {"role": "user", "content": [{"type": "text", "text": "look"}, PNG]},
            {"role": "assistant", "content": None, "tool_calls": [CALL]},
            {"role": "tool", "tool_call_id": "call_1", "content": "sunny"},
        ],
    )
    sent = upstream.sent
    assert sent["options"] == {"num_predict": 50, "temperature": 0, "stop": ["END"]}
    assert sent["format"] == "json"
    assert sent["tools"] == [TOOL]
    user, assistant, tool = sent["messages"]
    assert user == {"role": "user", "content": "look", "images": ["AAAA"]}
    assert assistant["tool_calls"][0]["function"]["arguments"] == {"city": "Pune"}
    assert tool == {"role": "tool", "content": "sunny", "tool_name": "weather"}


async def test_ollama_rejects_what_it_cannot_do():
    with pytest.raises(ProviderError, match="tool_choice") as caught:
        await Upstream("ollama", OLLAMA_OK).complete(tools=[TOOL], tool_choice="required")
    assert caught.value.retryable


async def test_ollama_stream():
    call = {"function": {"name": "weather", "arguments": {"city": "Pune"}}}
    chunks = await Upstream(
        "ollama",
        ndjson(
            {"message": {"content": "", "thinking": "hmm"}, "done": False},
            {"message": {"content": "hey"}, "done": False},
            {"message": {"content": "", "tool_calls": [call]}, "done": False},
            {"message": {"content": "", "tool_calls": [call]}, "done": False},
            OLLAMA_OK | {"message": {"content": ""}},
        ),
    ).stream()
    assert text_of(chunks) == "hey"
    calls = [c["choices"][0]["delta"]["tool_calls"][0] for c in chunks[1:3]]
    assert [c["index"] for c in calls] == [0, 1]
    assert calls[0]["id"] != calls[1]["id"]
    assert json.loads(calls[0]["function"]["arguments"]) == {"city": "Pune"}
    assert chunks[-2]["choices"][0]["finish_reason"] == "tool_calls"
    assert chunks[-1]["choices"] == []
    assert chunks[-1]["usage"]["total_tokens"] == 5


@pytest.mark.parametrize("tail", [(), ({"error": "model crashed"},)])
async def test_ollama_stream_failure_after_output(tail):
    answer = ndjson({"message": {"content": "hey"}, "done": False}, *tail)
    stream = Upstream("ollama", answer).provider.stream("m", HELLO)
    assert text_of([await anext(stream)]) == "hey"
    with pytest.raises(ProviderError) as caught:
        await anext(stream)
    assert caught.value.retryable


@ALL
async def test_text_that_is_not_unicode_is_the_callers_fault(name):
    up = Upstream(name, httpx.Response(200, json=OK[name]))
    with pytest.raises(ProviderError) as e:
        await up.provider.complete(up.model, {"messages": [{"role": "user", "content": "\ud800"}]})
    assert (e.value.status, e.value.retryable) == (400, False)
    assert up.request is None


@pytest.mark.parametrize("size", [1, 7, 10_000])
async def test_stream_does_not_depend_on_how_the_network_splits_it(size):
    text = "a\u2028b\u00e9"  # U+2028 is a line break for str.splitlines, not for SSE
    chunk = {"choices": [{"index": 0, "delta": {"content": text}, "finish_reason": None}]}
    usage = {"choices": [], "usage": OPENAI_OK["usage"]}
    events = [json.dumps(e, ensure_ascii=False).encode() for e in (chunk, chunk, usage)]
    data = b"".join(b"data: " + e + b"\r\n\r\n" for e in [*events, b"[DONE]"])

    async def reads():
        for i in range(0, len(data), size):
            yield data[i : i + size]

    up = Upstream("openai", httpx.Response(200, content=reads()))
    chunks = [c async for c in up.provider.stream(up.model, HELLO)]
    assert chunks == [chunk, chunk, usage]
