"""Imitates the OpenAI, Anthropic and Ollama chat APIs so the gateway runs without API keys.

    uvicorn dev.mock_upstream:app --port 9100
    curl -X POST localhost:9100/control/openai -d '{"mode": "error"}' -H 'content-type: application/json'
"""

from __future__ import annotations

import asyncio
import hashlib
import itertools
import json
import math
import random
import re
import time
import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel

from gateway.evals.suites import Case, load_suites

TOKEN_SECONDS = 0.004
SLOW_SECONDS = 8  # longer than the provider timeout in config.demo.yaml
REPLY = (
    "This is a canned reply from the mock provider. It has no idea what you asked, but it streams "
    "one word at a time, counts its tokens and stops at the limit you set, which is all the "
    "gateway needs to meter usage, enforce budgets and fail over when a provider goes down."
).split()

# The evaluation lab's cases by their question, so that the demo has scores to show.
LAB_CASES = {c.messages[-1].content: (s.id, c) for s in load_suites().values() for c in s.cases}

Mode = Literal["ok", "error", "rate_limit", "slow", "cut_stream"]
modes: dict[str, Mode] = {"openai": "ok", "anthropic": "ok", "ollama": "ok"}
app = FastAPI(title="Mock LLM providers")


class Control(BaseModel):
    mode: Mode


@app.get("/control")
def show_modes() -> dict[str, Mode]:
    return modes


@app.post("/control/{provider}")
def set_mode(provider: str, control: Control) -> dict[str, Mode]:
    if provider not in modes:
        raise HTTPException(404, f"unknown provider {provider!r}")
    modes[provider] = control.mode
    return modes


class CutResponse(StreamingResponse):
    """Drops the connection after a few chunks, leaving the body unfinished."""

    async def stream_response(self, send) -> None:
        await send(
            {"type": "http.response.start", "status": self.status_code, "headers": self.raw_headers}
        )
        sent = 0
        async for chunk in self.body_iterator:
            await send({"type": "http.response.body", "body": chunk.encode(), "more_body": True})
            sent += 1
            if sent == 5:
                break


def error(provider: str, status: int, kind: str, message: str) -> JSONResponse:
    if provider == "openai":
        body: dict[str, Any] = {
            "error": {"message": message, "type": kind, "param": None, "code": None}
        }
    elif provider == "anthropic":
        body = {
            "type": "error",
            "error": {"type": kind, "message": message},
            "request_id": f"req_{uuid.uuid4().hex[:24]}",
        }
    else:
        body = {"error": message}
    return JSONResponse(body, status, headers={"retry-after": "2"} if status == 429 else None)


async def misbehave(provider: str) -> Response | None:
    """Simulated latency, then the failure to return, if one is switched on."""
    mode = modes[provider]
    await asyncio.sleep(SLOW_SECONDS if mode == "slow" else random.uniform(0.05, 0.25))
    if mode == "error":
        if provider == "anthropic":
            return error(provider, 529, "overloaded_error", "Overloaded")
        return error(provider, 500, "server_error", "The server had an error")
    if mode == "rate_limit":
        kind = "rate_limit_error" if provider == "anthropic" else "rate_limit_exceeded"
        return error(provider, 429, kind, "Rate limit reached")
    return None


def count_input_tokens(body: dict[str, Any]) -> int:
    """About four characters a token, plus a few tokens of framing per message."""
    messages = body["messages"]
    text = json.dumps([body.get("system") or "", *(m.get("content") or "" for m in messages)])
    return len(text) // 4 + 4 * len(messages)


def luck(*parts: str) -> float:
    """A number from 0 to 1 that is always the same for the same parts."""
    return int.from_bytes(hashlib.sha256("/".join(parts).encode()).digest()[:4]) / 2**32


def lab_case(body: dict[str, Any]) -> tuple[str, Case] | None:
    content = body["messages"][-1].get("content")
    if isinstance(content, list):
        content = "".join(part.get("text") or "" for part in content)
    return LAB_CASES.get(content)


def lab_reply(model: str, category: str, case: Case) -> str:
    """Right or plausibly wrong. Every model has a made-up skill per category."""
    skill = 0.62 + 0.36 * luck("skill", model, category)
    if luck("case", model, case.id) < skill:
        return case.good[0]
    return case.bad[int(luck("bad", model, case.id) * len(case.bad))]


async def make_reply(limit: int | None, body: dict[str, Any]) -> tuple[list[str], bool]:
    """The reply as one-token pieces, and whether the token limit cut it short.

    Most replies are short and a few are long, as with a real model.
    """
    if found := lab_case(body):
        await asyncio.sleep((0.05 + 0.6 * luck("speed", body["model"])) * random.uniform(0.7, 1.4))
        words = re.findall(r"\s*\S+", lab_reply(body["model"], *found))
        return words[:limit], limit is not None and len(words) > limit
    wanted = min(700, max(12, round(random.lognormvariate(math.log(90), 0.8))))
    size = min(wanted, limit) if limit else wanted
    return [w if i == 0 else f" {w}" for i, w in enumerate(itertools.islice(itertools.cycle(REPLY), size))], size < wanted


async def respond(
    provider: str,
    tokens: int,
    stream: bool,
    full: dict[str, Any],
    events: Iterator[str],
    media_type: str,
) -> Response:
    cut = modes[provider] == "cut_stream"
    if not stream:
        await asyncio.sleep(tokens * TOKEN_SECONDS)
    if not stream and not cut:
        return JSONResponse(full)
    if not stream:
        text = json.dumps(full)
        events, media_type = iter([text[: len(text) // 2]]), "application/json"

    async def paced() -> AsyncIterator[str]:
        for event in events:
            yield event
            await asyncio.sleep(random.uniform(0, 2 * TOKEN_SECONDS))

    return (CutResponse if cut else StreamingResponse)(paced(), media_type=media_type)


@app.post("/openai/v1/chat/completions")
async def openai(request: Request) -> Response:
    body = await request.json()
    if not body.get("messages") or not body.get("model"):
        return error("openai", 400, "invalid_request_error", "model and messages are required")
    if failure := await misbehave("openai"):
        return failure

    pieces, truncated = await make_reply(
        body.get("max_completion_tokens") or body.get("max_tokens"), body
    )
    finish = "length" if truncated else "stop"
    prompt = count_input_tokens(body)
    usage = {
        "prompt_tokens": prompt,
        "completion_tokens": len(pieces),
        "total_tokens": prompt + len(pieces),
    }
    base = {
        "id": f"chatcmpl-{uuid.uuid4().hex[:24]}",
        "created": int(time.time()),
        "model": body["model"],
    }
    include_usage = bool((body.get("stream_options") or {}).get("include_usage"))

    def chunk(choices: list[dict[str, Any]], chunk_usage: dict[str, int] | None = None) -> str:
        data = {**base, "object": "chat.completion.chunk", "choices": choices}
        if include_usage:
            data["usage"] = chunk_usage
        return f"data: {json.dumps(data)}\n\n"

    def choice(delta: dict[str, str], reason: str | None = None) -> list[dict[str, Any]]:
        return [{"index": 0, "delta": delta, "logprobs": None, "finish_reason": reason}]

    def events() -> Iterator[str]:
        yield chunk(choice({"role": "assistant", "content": ""}))
        for piece in pieces:
            yield chunk(choice({"content": piece}))
        yield chunk(choice({}, finish))
        if include_usage:
            yield chunk([], usage)
        yield "data: [DONE]\n\n"

    message = {"role": "assistant", "content": "".join(pieces), "refusal": None}
    full = {
        **base,
        "object": "chat.completion",
        "choices": [{"index": 0, "message": message, "logprobs": None, "finish_reason": finish}],
        "usage": usage,
    }
    return await respond(
        "openai", len(pieces), bool(body.get("stream")), full, events(), "text/event-stream"
    )


@app.post("/anthropic/v1/messages")
async def anthropic(request: Request) -> Response:
    body = await request.json()
    if "anthropic-version" not in request.headers:
        return error(
            "anthropic", 400, "invalid_request_error", "anthropic-version: header is required"
        )
    for name in ("model", "messages", "max_tokens"):
        if not body.get(name):
            return error("anthropic", 400, "invalid_request_error", f"{name}: Field required")
    if any(m["role"] not in ("user", "assistant") for m in body["messages"]):
        return error(
            "anthropic", 400, "invalid_request_error", "messages: use the top-level system parameter"
        )
    if failure := await misbehave("anthropic"):
        return failure

    pieces, truncated = await make_reply(body["max_tokens"], body)
    stop = {"stop_reason": "max_tokens" if truncated else "end_turn", "stop_sequence": None}
    prompt = count_input_tokens(body)
    base = {
        "id": f"msg_{uuid.uuid4().hex[:24]}",
        "type": "message",
        "role": "assistant",
        "model": body["model"],
    }

    def event(kind: str, **data: Any) -> str:
        return f"event: {kind}\ndata: {json.dumps({'type': kind, **data})}\n\n"

    def events() -> Iterator[str]:
        start = {
            **base,
            "content": [],
            "stop_reason": None,
            "stop_sequence": None,
            "usage": {"input_tokens": prompt, "output_tokens": 1},
        }
        yield event("message_start", message=start)
        yield event("content_block_start", index=0, content_block={"type": "text", "text": ""})
        yield event("ping")
        for piece in pieces:
            yield event("content_block_delta", index=0, delta={"type": "text_delta", "text": piece})
        yield event("content_block_stop", index=0)
        yield event("message_delta", delta=stop, usage={"output_tokens": len(pieces)})
        yield event("message_stop")

    full = {
        **base,
        "content": [{"type": "text", "text": "".join(pieces)}],
        **stop,
        "usage": {"input_tokens": prompt, "output_tokens": len(pieces)},
    }
    return await respond(
        "anthropic", len(pieces), bool(body.get("stream")), full, events(), "text/event-stream"
    )


@app.post("/ollama/api/chat")
async def ollama(request: Request) -> Response:
    started = time.perf_counter_ns()
    body = await request.json()
    if not body.get("model"):
        return error("ollama", 400, "invalid_request", "model is required")
    if failure := await misbehave("ollama"):
        return failure

    limit = (body.get("options") or {}).get("num_predict")
    pieces, truncated = await make_reply(limit if limit and limit > 0 else None, body)  # -1 means no limit

    def line(content: str, **extra: Any) -> dict[str, Any]:
        return {
            "model": body["model"],
            "created_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
            "message": {"role": "assistant", "content": content},
            "done": False,
            **extra,
        }

    def final(content: str) -> dict[str, Any]:
        elapsed = time.perf_counter_ns() - started
        return line(
            content,
            done=True,
            done_reason="length" if truncated else "stop",
            total_duration=elapsed,
            load_duration=elapsed // 10,
            prompt_eval_count=count_input_tokens(body),
            prompt_eval_duration=elapsed // 5,
            eval_count=len(pieces),
            eval_duration=elapsed // 2,
        )

    def events() -> Iterator[str]:
        for piece in pieces:
            yield json.dumps(line(piece)) + "\n"
        yield json.dumps(final("")) + "\n"

    # Unlike the other two, Ollama streams unless told not to.
    stream = body.get("stream", True)
    return await respond(
        "ollama", len(pieces), stream, final("".join(pieces)), events(), "application/x-ndjson"
    )
