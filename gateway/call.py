"""One chat request, from reservation to settlement."""

from __future__ import annotations

import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import anyio
import orjson
from fastapi.responses import StreamingResponse
from opentelemetry.trace import Span, Status, StatusCode
from pydantic import BaseModel, ConfigDict, Field
from redis.exceptions import RedisError

from gateway.config import TeamConfig
from gateway.core import Gateway
from gateway.errors import APIError, error_body
from gateway.types import (
    NANO_PER_USD,
    AllTargetsFailed,
    Attempt,
    LimitExceeded,
    ProviderError,
    RequestRecord,
    Reservation,
    Routed,
    Target,
)

log = logging.getLogger("gateway")

IMAGE_TOKENS = 1600


class ChatRequest(BaseModel):
    """Only the fields the gateway needs are checked. The rest passes through."""

    model_config = ConfigDict(extra="allow")

    model: str
    messages: list[dict[str, Any]] = Field(min_length=1)
    stream: bool = False
    stream_options: dict[str, Any] | None = None
    max_tokens: int | None = Field(default=None, gt=0)
    max_completion_tokens: int | None = Field(default=None, gt=0)
    n: int | None = Field(default=None, ge=1, le=1)


def estimate_tokens(value: Any) -> int:
    """A deliberately high guess (3 bytes per token): holds are corrected after the call."""
    if isinstance(value, str):
        size = len(value) if value.isascii() else len(value.encode("utf-8", "ignore"))
        return size // 3 + 1
    if isinstance(value, dict):
        if value.get("type") == "image_url":
            return IMAGE_TOKENS
        return sum(estimate_tokens(k) + estimate_tokens(v) for k, v in value.items())
    if isinstance(value, list):
        return sum(estimate_tokens(v) for v in value)
    return 1


class Call:
    """One chat request from reservation to settlement."""

    def __init__(
        self,
        gw: Gateway,
        team: TeamConfig,
        req: ChatRequest,
        span: Span,
        targets: list[Target] | None = None,
    ) -> None:
        """`targets` replaces the ones behind the alias, for callers that must not fail over."""
        self.gw, self.team, self.req, self.span = gw, team, req, span
        self.id = f"req_{uuid.uuid4().hex}"
        self.started = time.perf_counter()
        self.started_at = int(time.time() * 1000)
        self.error_code: str | None = None
        self.first_token_ms: float | None = None
        self.attempts: list[Attempt] = []
        self.targets = targets or gw.targets[req.model]
        max_tokens = req.max_completion_tokens or req.max_tokens or gw.config.default_max_tokens
        self.body = req.model_dump(exclude_unset=True, exclude={"max_completion_tokens"})
        # Always capped, so the reservation bounds what the call can cost.
        self.body["max_tokens"] = max_tokens
        self.input_estimate = estimate_tokens(
            {k: self.body[k] for k in ("messages", "tools", "response_format") if k in self.body}
        )
        self.max_tokens = max_tokens
        self.reservation: Reservation | None = None
        self.target: Target | None = None
        self.usage: tuple[int, int] | None = None
        self.streamed_tokens = 0
        self.status = 500
        self.finished = False
        self.tokens_in = self.tokens_out = self.cost_nano = 0  # set by finish()

    async def reserve(self) -> None:
        cost = max(t.cost_nano(self.input_estimate, self.max_tokens) for t in self.targets)
        try:
            self.reservation = await self.gw.limiter.acquire(
                self.team, self.input_estimate + self.max_tokens, cost
            )
        except LimitExceeded as e:
            self.gw.metrics.rejection(self.team.name, e.kind)
            if e.kind == "tokens" and e.retry_after is None:
                raise APIError(413, "request_too_large", e.message) from e
            if e.kind == "budget":
                # OpenAI SDKs honour this header; retrying cannot help until next month.
                raise APIError(
                    429, "budget_exceeded", e.message, {"x-should-retry": "false"}
                ) from e
            headers = {"retry-after": str(max(1, round(e.retry_after or 1)))}
            raise APIError(429, "rate_limit_exceeded", e.message, headers) from e
        except RedisError as e:
            # Fail closed: without Redis nothing would enforce the budget.
            log.error("limiter unavailable: %s", e)
            self.gw.metrics.rejection(self.team.name, "limiter_unavailable")
            raise APIError(503, "limiter_unavailable", "Rate limiter is unavailable.") from e

    async def route(self) -> Routed:
        router = self.gw.router
        try:
            send = router.stream if self.req.stream else router.complete
            routed = await send(self.targets, self.body, self.on_attempt)
        except ProviderError as e:
            raise APIError(e.status or 502, "provider_rejected_request", e.message) from e
        except AllTargetsFailed as e:
            log.error("%s all targets failed: %s", self.id, e)
            if all(x.status in (400, 413, 422) for x in e.errors):
                raise APIError(400, "unsupported_request", str(e)) from e
            waits = [x.retry_after for x in e.errors if x.retry_after]
            headers = {"retry-after": str(max(1, round(min(waits))))} if waits else {}
            raise APIError(
                503, "all_providers_failed", "Every provider for this model failed.", headers
            ) from e
        self.target = routed.target
        return routed

    def on_attempt(self, attempt: Attempt) -> None:
        self.attempts.append(attempt)
        # On the request's own span: a stream ends after the span stopped being the current one.
        self.span.add_event(
            "provider.attempt",
            {
                "provider": attempt.provider,
                "model": attempt.model,
                "outcome": attempt.outcome,
                "seconds": attempt.ms / 1000,
            },
        )

    def headers(self, routed: Routed) -> dict[str, str]:
        return {
            "x-request-id": self.id,
            "x-gateway-provider": routed.target.provider,
            "x-gateway-model": routed.target.model,
            "x-gateway-failed-providers": ",".join(
                dict.fromkeys(e.provider for e in routed.failed)
            ),
        }

    def read_usage(self, payload: dict[str, Any]) -> None:
        if usage := payload.get("usage"):
            self.usage = (usage.get("prompt_tokens") or 0, usage.get("completion_tokens") or 0)

    async def events(self, routed: Routed) -> AsyncIterator[bytes]:
        assert routed.chunks is not None
        wants_usage = bool((self.req.stream_options or {}).get("include_usage"))
        first = True
        try:
            async for chunk in routed.chunks:
                if first:
                    first = False
                    seconds = time.perf_counter() - self.started
                    self.first_token_ms = seconds * 1000
                    self.gw.metrics.first_token(
                        routed.target.provider, routed.target.model, seconds
                    )
                self.read_usage(chunk)
                choices = chunk.get("choices")
                for choice in choices or ():
                    for value in (choice.get("delta") or {}).values():
                        if value:
                            self.streamed_tokens += estimate_tokens(value)
                if choices or wants_usage:
                    yield b"data: " + orjson.dumps(chunk) + b"\n\n"
            self.status = 200
            yield b"data: [DONE]\n\n"
        except ProviderError as e:
            # The headers are gone, so the error travels in-band and [DONE] is withheld.
            log.error("%s stream from %s broke: %s", self.id, e.provider, e.message)
            self.status = 502
            self.error_code = "stream_interrupted"
            body = error_body(502, "stream_interrupted", "The provider stream was interrupted.")
            yield b"data: " + orjson.dumps(body) + b"\n\n"

    async def finish(self) -> None:
        """Settle and record exactly once, whatever happened."""
        if self.finished:
            return
        self.finished = True
        metrics, team = self.gw.metrics, self.team.name
        tokens_in = tokens_out = cost = 0
        if self.target:
            # Without reported usage (a broken or abandoned stream) charge what was seen.
            tokens_in, tokens_out = self.usage or (
                self.input_estimate,
                min(self.streamed_tokens, self.max_tokens),
            )
            cost = self.target.cost_nano(tokens_in, tokens_out)
            where = (team, self.target.provider, self.target.model)
            metrics.tokens(*where, tokens_in, tokens_out)
            metrics.cost(*where, cost)
            self.span.set_attributes(
                {
                    "gen_ai.provider.name": self.target.provider,
                    "gen_ai.response.model": self.target.model,
                    "gen_ai.usage.input_tokens": tokens_in,
                    "gen_ai.usage.output_tokens": tokens_out,
                    "gateway.cost_usd": cost / NANO_PER_USD,
                }
            )
        self.tokens_in, self.tokens_out, self.cost_nano = tokens_in, tokens_out, cost
        if self.reservation:
            try:
                await self.gw.limiter.settle(self.reservation, tokens_in + tokens_out, cost)
            except RedisError as e:
                log.error("%s could not settle %d nano-USD: %s", self.id, cost, e)
        self.gw.request_log.add(self.record(tokens_in, tokens_out, cost))
        metrics.request(team, self.req.model, self.status, time.perf_counter() - self.started)
        self.span.set_attribute("http.response.status_code", self.status)
        if self.status >= 500:
            self.span.set_status(Status(StatusCode.ERROR))
        self.span.end()

    def record(self, tokens_in: int, tokens_out: int, cost: int) -> RequestRecord:
        ctx = self.span.get_span_context()
        return RequestRecord(
            id=self.id,
            at=self.started_at,
            team=self.team.name,
            model=self.req.model,
            stream=self.req.stream,
            status=self.status,
            error_code=self.error_code,
            provider=self.target.provider if self.target else None,
            upstream_model=self.target.model if self.target else None,
            input_tokens=tokens_in,
            output_tokens=tokens_out,
            cost_usd=cost / NANO_PER_USD,
            usage_estimated=self.target is not None and self.usage is None,
            latency_ms=(time.perf_counter() - self.started) * 1000,
            first_token_ms=self.first_token_ms,
            attempts=self.attempts,
            trace_id=f"{ctx.trace_id:032x}" if ctx.is_valid else None,
        )


class MeteredStream(StreamingResponse):
    """Runs `on_close` even if the client leaves before the body generator starts."""

    def __init__(self, *args: Any, on_close: Callable[[], Awaitable[None]], **kw: Any) -> None:
        super().__init__(*args, media_type="text/event-stream", **kw)
        self.on_close = on_close

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True):
                await self.on_close()
