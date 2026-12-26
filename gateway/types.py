"""Types shared by every module. The gateway speaks the OpenAI chat format internally."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Protocol

NANO_PER_USD = 1_000_000_000


@dataclass(frozen=True)
class LongPrompt:
    """Higher prices that apply to the whole call once the prompt passes a size."""

    above_tokens: int
    input_usd_per_mtok: float
    output_usd_per_mtok: float


@dataclass(frozen=True)
class Target:
    """One provider/model pair that can serve a public model alias."""

    provider: str
    model: str
    input_usd_per_mtok: float = 0.0
    output_usd_per_mtok: float = 0.0
    long_prompt: LongPrompt | None = None

    def cost_nano(self, input_tokens: int, output_tokens: int) -> int:
        """Cost in nano-USD. Integers keep Redis arithmetic exact."""
        tier = self.long_prompt
        price = tier if tier and input_tokens > tier.above_tokens else self
        usd_per_mtok = (
            input_tokens * price.input_usd_per_mtok + output_tokens * price.output_usd_per_mtok
        )
        return round(usd_per_mtok * 1000)


class ProviderError(Exception):
    """A failed upstream call. `retryable` decides whether the router tries the next target."""

    def __init__(
        self,
        provider: str,
        message: str,
        *,
        status: int | None = None,
        retryable: bool = True,
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.provider = provider
        self.message = message
        self.status = status
        self.retryable = retryable
        self.retry_after = retry_after


class Provider(Protocol):
    name: str

    async def complete(self, model: str, body: dict[str, Any]) -> dict[str, Any]:
        """Return an OpenAI `chat.completion` dict, always including `usage`."""
        ...

    def stream(self, model: str, body: dict[str, Any]) -> AsyncIterator[dict[str, Any]]:
        """Yield OpenAI `chat.completion.chunk` dicts. The last has `choices: []` and `usage`."""
        ...

    async def aclose(self) -> None: ...


@dataclass
class Routed:
    """The outcome of routing: who served it, and what failed on the way."""

    target: Target
    response: dict[str, Any] | None = None
    chunks: AsyncIterator[dict[str, Any]] | None = None
    failed: list[ProviderError] = field(default_factory=list)


class AllTargetsFailed(Exception):
    def __init__(self, errors: list[ProviderError]) -> None:
        super().__init__("; ".join(f"{e.provider}: {e.message}" for e in errors))
        self.errors = errors


class LimitExceeded(Exception):
    """`kind` is "requests", "tokens" or "budget"."""

    def __init__(self, kind: str, message: str, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.retry_after = retry_after


@dataclass(frozen=True)
class Reservation:
    """Tokens and money held for a request until its real usage is known."""

    id: str
    team: str
    period: str
    tokens: int
    cost_nano: int


@dataclass(frozen=True)
class Attempt:
    """One try at one provider. `outcome` is one of `metrics.OUTCOMES`."""

    provider: str
    model: str
    outcome: str
    ms: float


@dataclass(frozen=True)
class RequestRecord:
    """What the request log keeps about a finished request. Never prompts or completions."""

    id: str
    at: int  # start, Unix ms
    team: str
    model: str
    stream: bool
    status: int
    error_code: str | None
    provider: str | None
    upstream_model: str | None
    input_tokens: int
    output_tokens: int
    cost_usd: float
    usage_estimated: bool
    latency_ms: float
    first_token_ms: float | None
    attempts: list[Attempt]
    trace_id: str | None
