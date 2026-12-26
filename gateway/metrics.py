"""Prometheus metrics. Label values must come from the config, never straight from a request:
callers pass a fixed placeholder such as "unknown" for an unrecognised team or model."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from prometheus_client import (
    CONTENT_TYPE_LATEST,
    CollectorRegistry,
    Counter,
    Gauge,
    Histogram,
    generate_latest,
)

from gateway.types import NANO_PER_USD

OUTCOMES = ("ok", "error", "timeout", "rate_limited", "circuit_open")
CIRCUIT_STATES = {"closed": 0, "half_open": 1, "open": 2}

# A completion takes anywhere from a moment to minutes; the first token should be quick.
DURATION_BUCKETS = (0.1, 0.25, 0.5, 1, 2, 3, 5, 8, 13, 20, 30, 45, 60, 120, 300)
FIRST_TOKEN_BUCKETS = (0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10, 20, 30, 60)


class Metrics:
    def __init__(self, registry: CollectorRegistry | None = None) -> None:
        self.registry = registry or CollectorRegistry()

        def make(kind, name: str, doc: str, labels: str, **kwargs):
            return kind(
                f"llm_gateway_{name}", doc, labels.split(), registry=self.registry, **kwargs
            )

        self._requests = make(
            Counter, "requests_total", "Requests answered, by HTTP status", "team model status"
        )
        self._duration = make(
            Histogram,
            "request_duration_seconds",
            "Request duration including streaming; 4xx answers are left out",
            "team model",
            buckets=DURATION_BUCKETS,
        )
        self._inflight = make(Gauge, "inflight_requests", "Requests in progress", "team")
        self._rejections = make(
            Counter, "rejections_total", "Requests refused by the gateway", "team reason"
        )
        self._tokens = make(
            Counter, "tokens_total", "Tokens used", "team provider model direction"
        )
        self._cost = make(Counter, "cost_usd_total", "Spend in USD", "team provider model")
        self._spent = make(Gauge, "budget_spent_usd", "Spend this budget period", "team")
        self._limit = make(Gauge, "budget_limit_usd", "Budget for the period", "team")
        self._first_token = make(
            Histogram,
            "time_to_first_token_seconds",
            "Time to the first streamed token",
            "provider model",
            buckets=FIRST_TOKEN_BUCKETS,
        )
        self._attempts = make(
            Counter, "attempts_total", "Upstream attempts by outcome", "provider model outcome"
        )
        self._attempt_duration = make(
            Histogram,
            "attempt_duration_seconds",
            "Duration of attempts that reached the provider",
            "provider model",
            buckets=DURATION_BUCKETS,
        )
        self._failovers = make(
            Counter, "failovers_total", "Moves to the next target", "from_provider to_provider"
        )
        self._circuit = make(
            Gauge, "circuit_state", "Circuit: 0 closed, 1 half-open, 2 open", "provider"
        )

    def request(self, team: str, model: str, status: int, seconds: float) -> None:
        self._requests.labels(team, model, str(status)).inc()
        # Instant 4xx refusals would drag the percentiles down.
        if not 400 <= status < 500:
            self._duration.labels(team, model).observe(seconds)

    def rejection(self, team: str, reason: str) -> None:
        self._rejections.labels(team, reason).inc()

    def tokens(
        self, team: str, provider: str, model: str, input_tokens: int, output_tokens: int
    ) -> None:
        self._tokens.labels(team, provider, model, "input").inc(input_tokens)
        self._tokens.labels(team, provider, model, "output").inc(output_tokens)

    def cost(self, team: str, provider: str, model: str, cost_nano: int) -> None:
        self._cost.labels(team, provider, model).inc(cost_nano / NANO_PER_USD)

    def budget(self, team: str, spent_usd: float, limit_usd: float) -> None:
        self._spent.labels(team).set(spent_usd)
        self._limit.labels(team).set(limit_usd)

    def first_token(self, provider: str, model: str, seconds: float) -> None:
        self._first_token.labels(provider, model).observe(seconds)

    @contextmanager
    def inflight(self, team: str) -> Iterator[None]:
        with self._inflight.labels(team).track_inprogress():
            yield

    def attempt(self, provider: str, model: str, outcome: str, seconds: float) -> None:
        if outcome not in OUTCOMES:
            raise ValueError(f"unknown attempt outcome {outcome!r}")
        # Start every outcome at 0, or rate() would miss the first failure of each kind.
        for known in OUTCOMES:
            self._attempts.labels(provider, model, known)
        self._attempts.labels(provider, model, outcome).inc()
        if outcome != "circuit_open":
            self._attempt_duration.labels(provider, model).observe(seconds)

    def expect_failover(self, from_provider: str, to_provider: str) -> None:
        """Starts the series at 0, so rate() also sees the first failover."""
        self._failovers.labels(from_provider, to_provider)

    def failover(self, from_provider: str, to_provider: str) -> None:
        self._failovers.labels(from_provider, to_provider).inc()

    def circuit(self, provider: str, state: str) -> None:
        self._circuit.labels(provider).set(CIRCUIT_STATES[state])

    def render(self) -> tuple[bytes, str]:
        return generate_latest(self.registry), CONTENT_TYPE_LATEST
