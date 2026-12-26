"""The long-lived parts of one gateway process, wired together."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import time
from typing import TYPE_CHECKING

import httpx
from fastapi import Request
from opentelemetry import trace
from redis.asyncio import Redis

from gateway.config import GatewayConfig, TeamConfig
from gateway.errors import APIError
from gateway.limits import Limiter
from gateway.metrics import Metrics
from gateway.providers import build_providers
from gateway.request_log import RequestLog
from gateway.router import Router

if TYPE_CHECKING:
    from gateway.call import Call

log = logging.getLogger("gateway")

SETTLE_TIMEOUT_SECONDS = 5


class RouteObserver:
    """Forwards router events to metrics, and failovers to the current trace span."""

    def __init__(self, metrics: Metrics) -> None:
        self.metrics = metrics

    def attempt(self, provider: str, model: str, outcome: str, seconds: float) -> None:
        self.metrics.attempt(provider, model, outcome, seconds)

    def failover(self, from_provider: str, to_provider: str) -> None:
        self.metrics.failover(from_provider, to_provider)
        trace.get_current_span().add_event(
            "provider.failover", {"from": from_provider, "to": to_provider}
        )

    def circuit(self, provider: str, state: str) -> None:
        self.metrics.circuit(provider, state)
        log.warning("circuit for %s is now %s", provider, state)


class Gateway:
    def __init__(
        self,
        config: GatewayConfig,
        redis: Redis,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.config = config
        self.redis = redis
        self.limiter = Limiter(redis)
        self.metrics = Metrics()
        self.request_log = RequestLog(redis)
        self.providers = build_providers(config, transport)
        self.router = Router(self.providers, config.routing, RouteObserver(self.metrics))
        self.targets = {
            alias: [t.to_target() for t in targets] for alias, targets in config.models.items()
        }
        self.calls: set[Call] = set()  # not settled yet
        self.teams = {t.api_key_sha256: t for t in config.teams}
        for name in config.providers:
            self.metrics.circuit(name, "closed")
        for targets in self.targets.values():
            for a, b in zip(targets, targets[1:]):
                self.metrics.expect_failover(a.provider, b.provider)

    async def aclose(self) -> None:
        # The server does not wait for the requests it cancels, and they still have to settle.
        deadline = time.monotonic() + SETTLE_TIMEOUT_SECONDS
        while self.calls and time.monotonic() < deadline:
            await asyncio.sleep(0.02)
        if self.calls:
            log.error("closing with %d requests unsettled", len(self.calls))
        for provider in self.providers.values():
            await provider.aclose()
        await self.request_log.aclose()
        await self.redis.aclose()

    def authenticate(self, request: Request) -> TeamConfig:
        scheme, _, key = request.headers.get("authorization", "").partition(" ")
        digest = hashlib.sha256(key.strip().encode()).hexdigest()
        team = self.teams.get(digest) if scheme.lower() == "bearer" else None
        if team is None:
            raise APIError(401, "invalid_api_key", "Missing or unknown gateway API key.")
        return team
