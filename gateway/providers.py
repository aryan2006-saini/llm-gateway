"""Upstream adapters. Each one takes an OpenAI chat request and answers in the OpenAI format."""

from __future__ import annotations

import json
import math
import time
import uuid
from collections.abc import AsyncIterator, Iterator
from contextlib import aclosing, contextmanager
from email.utils import parsedate_to_datetime
from typing import Any

import httpx
import orjson

from gateway.config import GatewayConfig, ProviderConfig
from gateway.types import Provider, ProviderError

Json = dict[str, Any]

# The caller's fault: another target would reject the request too.
NOT_RETRYABLE = {400, 413, 422}
ANTHROPIC_VERSION = "2026-10-21"
# Anthropic requires max_tokens. Used only when the request does not set a limit.
ANTHROPIC_MAX_TOKENS = 4096


class HttpProvider:
    """HTTP plumbing and error mapping shared by the adapters.

    Timeouts surface as status 504 and unusable upstream bodies as 502; connection failures
    have no status.
    """

    def __init__(
        self, name: str, config: ProviderConfig, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.name = name
        self._config = config
        self._base_url = config.base_url.rstrip("/")
        self._client = httpx.AsyncClient(
            transport=transport,
            timeout=httpx.Timeout(config.timeout_seconds, connect=min(10, config.timeout_seconds)),
            # Concurrency is governed by rate limits, not by queueing for a connection.
            limits=httpx.Limits(max_connections=None, max_keepalive_connections=100),
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    def _headers(self) -> dict[str, str]:
        # Without api_key_env the server is taken to need no key (local or self-hosted).
        return self._auth(self._api_key()) if self._config.api_key_env else {}

    def _auth(self, key: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {key}"}

    def _api_key(self) -> str:
        key = (self._config.api_key or "").strip()
        if not key:
            raise self._error(f"no API key: set {self._config.api_key_env}", 401)
        if not (key.isascii() and key.isprintable()):
            raise self._error(f"{self._config.api_key_env} is not a valid API key", 401)
        return key

    def _error(
        self,
        message: str,
        status: int | None = None,
        *,
        retryable: bool | None = None,
        retry_after: float | None = None,
    ) -> ProviderError:
        if retryable is None:
            retryable = status not in NOT_RETRYABLE
        return ProviderError(
            self.name, message, status=status, retryable=retryable, retry_after=retry_after
        )

    def _unsupported(self, feature: str) -> ProviderError:
        """Valid request, wrong provider: another target may still serve it."""
        return self._error(f"{feature} is not supported", 400, retryable=True)

    @contextmanager
    def _reading_request(self) -> Iterator[None]:
        try:
            yield
        except (AttributeError, KeyError, TypeError, ValueError) as exc:
            raise self._error("malformed chat request", 400) from exc

    @contextmanager
    def _reading_response(self) -> Iterator[None]:
        # Only exception types are reported: httpx messages can quote header values.
        try:
            yield
        except httpx.TimeoutException as exc:
            raise self._error(f"timed out ({type(exc).__name__})", 504) from exc
        except (httpx.HTTPError, httpx.InvalidURL) as exc:
            raise self._error(f"connection failed ({type(exc).__name__})") from exc
        except (AttributeError, IndexError, KeyError, TypeError, ValueError) as exc:
            raise self._error("malformed upstream response", 502) from exc

    def _encoded(self, payload: Json) -> tuple[dict[str, str], bytes]:
        headers = {"Content-Type": "application/json"} | self._headers()
        with self._reading_request():
            return headers, orjson.dumps(payload)

    async def _post(self, path: str, payload: Json) -> Json:
        headers, content = self._encoded(payload)
        with self._reading_response():
            response = await self._client.post(
                self._base_url + path, content=content, headers=headers
            )
            if not response.is_success:
                raise self._status_error(response)
            data = orjson.loads(response.content)
            if not isinstance(data, dict):
                raise ValueError("expected an object")
            return data

    async def _lines(self, path: str, payload: Json) -> AsyncIterator[list[bytes]]:
        """The complete lines of each network read. Batches spare a generator step per line."""
        headers, content = self._encoded(payload)
        with self._reading_response():
            async with self._client.stream(
                "POST", self._base_url + path, content=content, headers=headers
            ) as response:
                if not response.is_success:
                    await response.aread()
                    raise self._status_error(response)
                # Not aiter_lines(): it also splits on U+2028, which is legal inside JSON strings.
                pending = b""
                async for data in response.aiter_bytes():
                    *lines, pending = (pending + data).split(b"\n")
                    yield lines
                yield [pending]

    async def _sse(self, path: str, payload: Json) -> AsyncIterator[list[bytes]]:
        async with aclosing(self._lines(path, payload)) as batches:
            async for lines in batches:
                yield [line[5:].strip() for line in lines if line.startswith(b"data:")]

    def _status_error(self, response: httpx.Response) -> ProviderError:
        status = response.status_code
        if status in (401, 403):  # Upstreams quote parts of the key in these messages.
            message = "upstream rejected the gateway's credentials"
        else:
            message = f"upstream returned {status}{self._detail(response)}"
        return self._error(message, status, retry_after=parse_retry_after(response.headers))

    def _detail(self, response: httpx.Response) -> str:
        try:
            error = response.json()["error"]
            return self._describe(error)
        except (KeyError, TypeError, ValueError):
            return ""

    def _describe(self, error: Any) -> str:
        text = error.get("message") if isinstance(error, dict) else error
        if not isinstance(text, str) or not text:
            return ""
        if key := (self._config.api_key or "").strip():
            text = text.replace(key, "[redacted]")
        return f": {text[:300]}"


def parse_retry_after(headers: httpx.Headers) -> float | None:
    value = headers.get("retry-after")
    if not value:
        return None
    try:
        seconds = float(value)
    except ValueError:
        try:
            seconds = parsedate_to_datetime(value).timestamp() - time.time()
        except ValueError:
            return None
    return max(0.0, seconds) if math.isfinite(seconds) else None


class OpenAIProvider(HttpProvider):
    def _payload(self, model: str, body: Json, stream: bool) -> Json:
        payload = {k: v for k, v in body.items() if v is not None}
        payload |= {"model": model, "stream": stream}
        if (limit := payload.pop("max_tokens", None)) is not None:
            payload.setdefault("max_completion_tokens", limit)
        options = payload.pop("stream_options", {})
        if stream:
            payload["stream_options"] = {**options, "include_usage": True}
        if payload.get("n") == 1:  # The default, but newer models reject it when spelled out.
            del payload["n"]
        if model.startswith("gpt-6"):
            self._adapt_to_gpt6(payload)
        return payload

    def _adapt_to_gpt6(self, payload: Json) -> None:
        model = payload["model"]
        # These two only accept tools in Chat Completions with reasoning off.
        if payload.get("tools") and model in ("gpt-6-sol", "gpt-6-luna"):
            payload.setdefault("reasoning_effort", "none")
        # Reasoning only runs with default sampling.
        if payload.get("reasoning_effort") != "none":
            payload.pop("temperature", None)
            payload.pop("top_p", None)
        if payload.get("stop") and model in ("gpt-6-luna", "gpt-6.3-astra"):
            raise self._unsupported(f"`stop` with {model}")

    async def complete(self, model: str, body: Json) -> Json:
        with self._reading_request():
            payload = self._payload(model, body, stream=False)
        data = await self._post("/chat/completions", payload)
        with self._reading_response():
            data["choices"][0]["message"], data["usage"]["prompt_tokens"]
            data["usage"]["completion_tokens"]
        return data

    async def stream(self, model: str, body: Json) -> AsyncIterator[Json]:
        with self._reading_request():
            payload = self._payload(model, body, stream=True)
        final: Json | None = None
        async with aclosing(self._sse("/chat/completions", payload)) as batches:
            with self._reading_response():
                async for events in batches:
                    for event in events:
                        if event == b"[DONE]":
                            if final is None:
                                raise self._error("stream had no usage", 502)
                            yield final
                            return
                        chunk = orjson.loads(event)
                        if error := chunk.get("error"):
                            raise self._error(f"stream failed{self._describe(error)}", 502)
                        if usage := chunk.pop("usage", None):
                            usage["prompt_tokens"], usage["completion_tokens"]
                            final = {**chunk, "choices": [], "usage": usage}
                        if chunk["choices"]:
                            yield chunk
        raise self._error("stream ended early", 502)


class AnthropicProvider(HttpProvider):
    ERROR_STATUS = {
        "invalid_request_error": 400,
        "authentication_error": 401,
        "billing_error": 402,
        "permission_error": 403,
        "not_found_error": 404,
        "request_too_large": 413,
        "rate_limit_error": 429,
        "timeout_error": 504,
        "overloaded_error": 529,
    }
    FINISH = {
        "max_tokens": "length",
        "model_context_window_exceeded": "length",
        "tool_use": "tool_calls",
        "refusal": "content_filter",
    }
    # These reject tool_choice "any" and "tool".
    NO_FORCED_TOOLS = (
        "claude-opus-5-5",
        "claude-opus-5-6",
        "claude-sonnet-5-5",
        "claude-sonnet-5-6",
        "claude-fable-5-1",
        "claude-fable-5-2",
        "claude-mythos-5-1",
        "claude-mythos-5-2",
    )

    def _headers(self) -> dict[str, str]:
        return {"anthropic-version": ANTHROPIC_VERSION} | super()._headers()

    def _auth(self, key: str) -> dict[str, str]:
        return {"x-api-key": key}

    def _payload(self, model: str, body: Json, stream: bool) -> Json:
        """temperature, top_p, penalties and seed have no equivalent here and are dropped."""
        if (body.get("n") or 1) != 1:
            raise self._unsupported("n > 1")
        system, messages = self._messages(body["messages"])
        payload: Json = {
            "model": model,
            "stream": stream,
            "messages": messages,
            "max_tokens": body.get("max_completion_tokens")
            or body.get("max_tokens")
            or ANTHROPIC_MAX_TOKENS,
        }
        if stop := body.get("stop"):
            payload["stop_sequences"] = [stop] if isinstance(stop, str) else stop
        output: Json = {}
        if effort := body.get("reasoning_effort"):
            output["effort"] = "low" if effort in ("none", "minimal") else effort
        response_format = body.get("response_format") or {}
        if response_format.get("type") == "json_schema":
            schema = response_format["json_schema"]["schema"]
            output["format"] = {"type": "json_schema", "schema": schema}
        elif response_format.get("type") == "json_object":
            system.append("Respond with one valid JSON object and nothing else.")
        if output:
            payload["output_config"] = output
        if tools := body.get("tools"):
            payload["tools"] = [self._tool(t) for t in tools]
            choice, instruction = self._tool_choice(model, body.get("tool_choice") or "auto")
            if body.get("parallel_tool_calls") is False and choice["type"] != "none":
                choice["disable_parallel_tool_use"] = True
            payload["tool_choice"] = choice
            if instruction:
                system.append(instruction)
        if system:
            payload["system"] = "\n\n".join(system)
        return payload

    def _messages(self, source: list[Json]) -> tuple[list[str], list[Json]]:
        system: list[str] = []
        messages: list[Json] = []
        for message in source:
            role = message["role"]
            blocks = self._blocks(message.get("content"))
            if role in ("system", "developer"):
                system += [b["text"] for b in blocks]
                continue
            if role == "tool":
                result: Json = {"type": "tool_result", "tool_use_id": message["tool_call_id"]}
                blocks = [result | ({"content": blocks} if blocks else {})]
            elif role == "assistant":
                blocks += [self._tool_use(call) for call in message.get("tool_calls") or []]
            elif role != "user":
                raise ValueError("unknown role")
            if not blocks:
                continue
            role = "assistant" if role == "assistant" else "user"
            # Results of parallel tool calls must share one user turn.
            if messages and messages[-1]["role"] == role:
                messages[-1]["content"] += blocks
            else:
                messages.append({"role": role, "content": blocks})
        return system, messages

    def _blocks(self, content: str | list[Json] | None) -> list[Json]:
        if isinstance(content, str) or content is None:
            content = [{"type": "text", "text": content or ""}]
        blocks: list[Json] = []
        for part in content:
            kind = part["type"]
            if kind in ("text", "refusal"):
                if part[kind]:  # Empty text blocks are rejected.
                    blocks.append({"type": "text", "text": part[kind]})
            elif kind == "image_url":
                url = part["image_url"]["url"]
                source: Json = {"type": "url", "url": url}
                if url.startswith("data:"):
                    media_type, data = split_data_url(url)
                    source = {"type": "base64", "media_type": media_type, "data": data}
                blocks.append({"type": "image", "source": source})
            else:
                raise self._unsupported(f"{kind!r} content")
        return blocks

    @staticmethod
    def _tool_use(call: Json) -> Json:
        function = call["function"]
        return {
            "type": "tool_use",
            "id": call["id"],
            "name": function["name"],
            "input": parse_arguments(function.get("arguments")),
        }

    def _tool(self, tool: Json) -> Json:
        if tool["type"] != "function":
            raise self._unsupported(f"{tool['type']!r} tool")
        function = tool["function"]
        schema = function.get("parameters") or {"type": "object", "properties": {}}
        converted = {"name": function["name"], "input_schema": schema}
        return converted | {k: function[k] for k in ("description", "strict") if function.get(k)}

    def _tool_choice(self, model: str, choice: str | Json) -> tuple[Json, str | None]:
        if choice in ("auto", "none"):
            return {"type": choice}, None
        name = None if choice == "required" else choice["function"]["name"]
        if model.startswith(self.NO_FORCED_TOOLS):
            wanted = f"the `{name}` tool" if name else "one of the provided tools"
            return {"type": "auto"}, f"You must answer by calling {wanted}."
        return ({"type": "tool", "name": name} if name else {"type": "any"}), None

    async def complete(self, model: str, body: Json) -> Json:
        with self._reading_request():
            payload = self._payload(model, body, stream=False)
        data = await self._post("/v1/messages", payload)
        with self._reading_response():
            blocks = data["content"]
            text = "".join(b["text"] for b in blocks if b["type"] == "text")
            calls = [
                tool_call(b["id"], b["name"], json.dumps(b["input"]))
                for b in blocks
                if b["type"] == "tool_use"
            ]
            finish = self._finish(data["stop_reason"])
            return completion(data["id"], model, text, calls, finish, self._usage(data["usage"]))

    async def stream(self, model: str, body: Json) -> AsyncIterator[Json]:
        with self._reading_request():
            payload = self._payload(model, body, stream=True)
        chunks: Chunks | None = None
        usage: Json = {}
        finish = "stop"
        calls = -1
        async with aclosing(self._sse("/v1/messages", payload)) as batches:
            with self._reading_response():
                async for events in batches:
                    for raw in events:
                        event = orjson.loads(raw)
                        chunk: Json | None = None
                        kind = event["type"]
                        if kind == "error":
                            status = self.ERROR_STATUS.get(event["error"].get("type"), 500)
                            detail = self._describe(event["error"])
                            raise self._error(f"stream failed{detail}", status)
                        if kind == "message_start":
                            chunks = Chunks(event["message"]["id"], model)
                            usage = dict(event["message"]["usage"])
                        elif kind == "content_block_start":
                            block = event["content_block"]
                            if block["type"] == "tool_use":
                                calls += 1
                                call = tool_call(block["id"], block["name"], "")
                                chunk = chunks.delta({"tool_calls": [{"index": calls, **call}]})
                            elif block["type"] == "text" and block["text"]:
                                chunk = chunks.delta({"content": block["text"]})
                        elif kind == "content_block_delta":
                            delta = event["delta"]
                            if delta["type"] == "text_delta":
                                chunk = chunks.delta({"content": delta["text"]})
                            elif delta["type"] == "input_json_delta" and delta["partial_json"]:
                                function = {"arguments": delta["partial_json"]}
                                call = {"index": calls, "function": function}
                                chunk = chunks.delta({"tool_calls": [call]})
                        elif kind == "message_delta":
                            finish = self._finish(event["delta"]["stop_reason"])
                            # Totals are cumulative, so later values replace earlier ones.
                            usage |= {k: v for k, v in event["usage"].items() if v is not None}
                        elif kind == "message_stop":
                            usage_chunk = chunks.usage(self._usage(usage))
                            yield chunks.finish(finish)
                            yield usage_chunk
                            return
                        if chunk:
                            yield chunk
        raise self._error("stream ended early", 502)

    def _finish(self, stop_reason: str | None) -> str:
        if stop_reason == "schema_enforcement_failed":
            raise self._error("output did not match the JSON schema", 502)
        return self.FINISH.get(stop_reason or "", "stop")

    @staticmethod
    def _usage(usage: Json) -> Json:
        """Anthropic reports cached input separately; the total input includes it."""
        cached = usage.get("cache_read_input_tokens") or 0
        written = usage.get("cache_creation_input_tokens") or 0
        prompt = usage["input_tokens"] + cached + written
        return usage_dict(prompt, usage["output_tokens"], cached)


class OllamaProvider(HttpProvider):
    OPTIONS = {
        "temperature": "temperature",
        "top_p": "top_p",
        "seed": "seed",
        "stop": "stop",
        "frequency_penalty": "frequency_penalty",
        "presence_penalty": "presence_penalty",
        "max_tokens": "num_predict",
        "max_completion_tokens": "num_predict",
    }

    def _payload(self, model: str, body: Json, stream: bool) -> Json:
        if (body.get("n") or 1) != 1:
            raise self._unsupported("n > 1")
        payload: Json = {
            "model": model,
            "stream": stream,
            "messages": self._messages(body["messages"]),
        }
        options = {o: body[k] for k, o in self.OPTIONS.items() if body.get(k) is not None}
        if options:
            payload["options"] = options
        if body.get("reasoning_effort") == "none":
            payload["think"] = False
        response_format = body.get("response_format") or {}
        if response_format.get("type") == "json_object":
            payload["format"] = "json"
        elif response_format.get("type") == "json_schema":
            payload["format"] = response_format["json_schema"]["schema"]
        choice = body.get("tool_choice") or "auto"
        if body.get("tools") and choice != "none":
            if choice != "auto":
                raise self._unsupported("forced tool_choice")
            payload["tools"] = body["tools"]
        return payload

    def _messages(self, source: list[Json]) -> list[Json]:
        names: dict[str, str] = {}  # Ollama links tool results by tool name, not call id.
        messages = []
        for message in source:
            role = "system" if message["role"] == "developer" else message["role"]
            text, images = self._content(message.get("content"))
            converted: Json = {"role": role, "content": text}
            if images:
                converted["images"] = images
            if calls := message.get("tool_calls"):
                names |= {c["id"]: c["function"]["name"] for c in calls}
                converted["tool_calls"] = [
                    {
                        "type": "function",
                        "function": {
                            "index": i,
                            "name": c["function"]["name"],
                            "arguments": parse_arguments(c["function"].get("arguments")),
                        },
                    }
                    for i, c in enumerate(calls)
                ]
            if role == "tool":
                converted["tool_name"] = names[message["tool_call_id"]]
            messages.append(converted)
        return messages

    def _content(self, content: str | list[Json] | None) -> tuple[str, list[str]]:
        if isinstance(content, str) or content is None:
            return content or "", []
        texts, images = [], []
        for part in content:
            kind = part["type"]
            if kind in ("text", "refusal"):
                texts.append(part[kind])
            elif kind == "image_url" and part["image_url"]["url"].startswith("data:"):
                images.append(split_data_url(part["image_url"]["url"])[1])
            else:
                raise self._unsupported("remote image" if kind == "image_url" else f"{kind!r} content")
        return "\n".join(texts), images

    @staticmethod
    def _calls(message: Json) -> list[Json]:
        return [
            tool_call(
                f"call_{uuid.uuid4().hex}",
                c["function"]["name"],
                json.dumps(c["function"].get("arguments") or {}),
            )
            for c in message.get("tool_calls") or []
        ]

    @staticmethod
    def _finish(done_reason: str | None, called: bool) -> str:
        if done_reason == "length":
            return "length"
        return "tool_calls" if called else "stop"

    @staticmethod
    def _usage(data: Json) -> Json:
        return usage_dict(data.get("prompt_eval_count") or 0, data.get("eval_count") or 0)

    async def complete(self, model: str, body: Json) -> Json:
        with self._reading_request():
            payload = self._payload(model, body, stream=False)
        data = await self._post("/api/chat", payload)
        with self._reading_response():
            message = data["message"]
            calls = self._calls(message)
            finish = self._finish(data.get("done_reason"), bool(calls))
            text = message.get("content") or ""
            return completion(new_id(), model, text, calls, finish, self._usage(data))

    async def stream(self, model: str, body: Json) -> AsyncIterator[Json]:
        with self._reading_request():
            payload = self._payload(model, body, stream=True)
        chunks = Chunks(new_id(), model)
        count = 0
        async with aclosing(self._lines("/api/chat", payload)) as batches:
            with self._reading_response():
                async for lines in batches:
                    for line in filter(bytes.strip, lines):
                        data = orjson.loads(line)
                        if error := data.get("error"):
                            raise self._error(f"stream failed{self._describe(error)}", 502)
                        message = data.get("message") or {}
                        delta: Json = {}
                        if text := message.get("content"):
                            delta["content"] = text
                        if calls := self._calls(message):
                            delta["tool_calls"] = [
                                {"index": i, **c} for i, c in enumerate(calls, start=count)
                            ]
                            count += len(calls)
                        done = data["done"]
                        if delta:
                            yield chunks.delta(delta)
                        if done:
                            yield chunks.finish(self._finish(data.get("done_reason"), count > 0))
                            yield chunks.usage(self._usage(data))
                            return
        raise self._error("stream ended early", 502)


class Chunks:
    """Builds the `chat.completion.chunk` dicts of one stream.

    The role goes out with the first real output rather than on its own, so an upstream that
    fails before producing anything can still be failed over.
    """

    def __init__(self, id: str, model: str) -> None:
        self._base = {
            "id": id,
            "object": "chat.completion.chunk",
            "created": int(time.time()),
            "model": model,
        }
        self._started = False

    def delta(self, delta: Json, finish: str | None = None) -> Json:
        if not self._started:
            self._started = True
            delta = {"role": "assistant", "content": "", **delta}
        choice = {"index": 0, "delta": delta, "finish_reason": finish}
        return {**self._base, "choices": [choice]}

    def finish(self, reason: str) -> Json:
        return self.delta({}, reason)

    def usage(self, usage: Json) -> Json:
        return {**self._base, "choices": [], "usage": usage}


def completion(
    id: str, model: str, text: str, calls: list[Json], finish: str, usage: Json
) -> Json:
    message: Json = {"role": "assistant", "content": None if calls and not text else text}
    if calls:
        message["tool_calls"] = calls
    return {
        "id": id,
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model,
        "choices": [{"index": 0, "message": message, "finish_reason": finish}],
        "usage": usage,
    }


def tool_call(id: str, name: str, arguments: str) -> Json:
    return {"id": id, "type": "function", "function": {"name": name, "arguments": arguments}}


def usage_dict(prompt: int, output: int, cached: int = 0) -> Json:
    return {
        "prompt_tokens": prompt,
        "completion_tokens": output,
        "total_tokens": prompt + output,
        "prompt_tokens_details": {"cached_tokens": cached},
    }


def parse_arguments(arguments: str | None) -> Json:
    parsed = json.loads(arguments or "{}")
    if not isinstance(parsed, dict):
        raise ValueError("tool arguments must be an object")
    return parsed


def split_data_url(url: str) -> tuple[str, str]:
    header, data = url.removeprefix("data:").split(",", 1)
    media_type, *params = header.split(";")
    if "base64" not in params:
        raise ValueError("images must be base64 encoded")
    return media_type, data


def new_id() -> str:
    return f"chatcmpl-{uuid.uuid4().hex}"


PROVIDERS = {"openai": OpenAIProvider, "anthropic": AnthropicProvider, "ollama": OllamaProvider}


def build_providers(
    config: GatewayConfig, transport: httpx.AsyncBaseTransport | None = None
) -> dict[str, Provider]:
    return {
        name: PROVIDERS[provider.type](name, provider, transport)
        for name, provider in config.providers.items()
    }
