"""Picks who serves a request: retries, failover and a circuit breaker per provider."""

from __future__ import annotations

import asyncio
import random
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from typing import Any, TypeVar

from gateway.config import RoutingConfig
from gateway.types import AllTargetsFailed, Attempt, Provider, ProviderError, Routed, Target

T = TypeVar("T")
OnAttempt = Callable[[Attempt], None]


class NullObserver:
    """Sees the events of every request. Subclass and override what you need."""

    def attempt(self, provider: str, model: str, outcome: str, seconds: float) -> None: ...

    def failover(self, from_provider: str, to_provider: str) -> None: ...

    def circuit(self, provider: str, state: str) -> None: ...


class Permit:
    """Leave to make one call. The first verdict counts; later ones are ignored."""

    def __init__(self, breaker: CircuitBreaker, epoch: int, probe: bool) -> None:
        self._breaker = breaker
        self._epoch = epoch
        self._settled = False
        self.probe = probe

    def success(self) -> None:
        self._settle(self._breaker._succeeded)

    def failure(self) -> None:
        self._settle(self._breaker._failed)

    def release(self) -> None:
        """The call ended without saying anything about the provider's health."""
        self._settle(self._breaker._released)

    def _settle(self, verdict: Callable[[], None]) -> None:
        # A call that began before the last state change says nothing about the current state.
        if not self._settled and self._epoch == self._breaker._epoch:
            verdict()
        self._settled = True


class CircuitBreaker:
    """Opens after `failures` in a row, then lets one probe at a time through after `cooldown`."""

    def __init__(
        self,
        failures: int,
        cooldown: float,
        clock: Callable[[], float] = time.monotonic,
        on_change: Callable[[str], None] = lambda state: None,
    ) -> None:
        self.state = "closed"
        self._threshold = failures
        self._cooldown = cooldown
        self._clock = clock
        self._on_change = on_change
        self._failures = 0
        self._opened_at = 0.0
        self._probing = False
        self._epoch = 0

    def acquire(self) -> Permit | None:
        """None means the provider must not be called now."""
        if self.state == "open" and self._clock() - self._opened_at >= self._cooldown:
            self._change("half_open")
        if self.state == "open" or self._probing:
            return None
        self._probing = self.state == "half_open"
        return Permit(self, self._epoch, self._probing)

    def _succeeded(self) -> None:
        self._failures = 0
        if self.state != "closed":
            self._change("closed")

    def _failed(self) -> None:
        self._failures += 1
        if self.state == "half_open" or self._failures >= self._threshold:
            self._opened_at = self._clock()
            self._change("open")

    def _released(self) -> None:
        self._probing = False

    def _change(self, state: str) -> None:
        self.state = state
        self._epoch += 1
        self._failures = 0
        self._probing = False
        self._on_change(state)


class Router:
    def __init__(
        self,
        providers: Mapping[str, Provider],
        config: RoutingConfig,
        observer: NullObserver | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._providers = providers
        self._config = config
        self._observer = observer or NullObserver()
        self._breakers = {
            name: CircuitBreaker(
                config.breaker_failures,
                config.breaker_cooldown_seconds,
                clock,
                lambda state, name=name: self._observer.circuit(name, state),
            )
            for name in providers
        }

    def states(self) -> dict[str, str]:
        return {name: breaker.state for name, breaker in self._breakers.items()}

    async def complete(
        self,
        targets: list[Target],
        body: dict[str, Any],
        on_attempt: OnAttempt = lambda attempt: None,
    ) -> Routed:
        """`on_attempt` hears about the attempts of this request only, as each one ends."""

        async def call(target: Target, permit: Permit, started: float) -> dict[str, Any]:
            response = await self._providers[target.provider].complete(target.model, body)
            permit.success()
            self._attempted(target, "ok", started, on_attempt)
            return response

        target, response, failed = await self._route(targets, call, on_attempt)
        return Routed(target, response=response, failed=failed)

    async def stream(
        self,
        targets: list[Target],
        body: dict[str, Any],
        on_attempt: OnAttempt = lambda attempt: None,
    ) -> Routed:
        """Close `chunks` with `aclose()` when it is not read to the end.

        The attempt that serves the stream ends, and is reported, when the stream does.
        """

        async def call(target: Target, permit: Permit, started: float) -> _Stream:
            upstream = self._providers[target.provider].stream(target.model, body)
            try:
                first = await anext(upstream)
            except StopAsyncIteration:
                raise ProviderError(target.provider, "empty stream", status=502) from None
            except BaseException:
                await _close(upstream)
                raise
            if permit.probe:
                # Output is proof enough; do not hold up other requests until the stream ends.
                permit.success()
                permit = self._breakers[target.provider].acquire() or permit
            return _Stream(self, target, upstream, first, permit, started, on_attempt)

        target, chunks, failed = await self._route(targets, call, on_attempt)
        return Routed(target, chunks=chunks, failed=failed)

    async def _route(
        self,
        targets: list[Target],
        call: Callable[[Target, Permit, float], Awaitable[T]],
        on_attempt: OnAttempt,
    ) -> tuple[Target, T, list[ProviderError]]:
        failed: list[ProviderError] = []
        for i, target in enumerate(targets):
            if i:
                self._observer.failover(targets[i - 1].provider, target.provider)
            for attempt in range(self._config.retries_per_target + 1):
                if attempt:
                    backoff = self._config.backoff_seconds * 2 ** (attempt - 1)
                    await asyncio.sleep(backoff * random.uniform(0.5, 1))
                started = time.monotonic()
                permit = self._breakers[target.provider].acquire()
                if permit is None:
                    self._attempted(target, "circuit_open", started, on_attempt)
                    failed.append(ProviderError(target.provider, "circuit open", status=503))
                    break
                try:
                    return target, await call(target, permit, started), failed
                except ProviderError as error:
                    self._record_failure(target, error, permit, started, on_attempt)
                    if not error.retryable:
                        raise
                    failed.append(error)
                    if not _worth_repeating(error):
                        break
                except BaseException:  # Cancelled: free the probe slot.
                    permit.release()
                    raise
        raise AllTargetsFailed(failed)

    def _record_failure(
        self,
        target: Target,
        error: ProviderError,
        permit: Permit,
        started: float,
        on_attempt: OnAttempt,
    ) -> None:
        if _is_unhealthy(error):
            permit.failure()
        else:
            permit.release()
        outcome = {429: "rate_limited", 408: "timeout", 504: "timeout"}.get(error.status, "error")
        self._attempted(target, outcome, started, on_attempt)

    def _attempted(
        self, target: Target, outcome: str, started: float, on_attempt: OnAttempt
    ) -> None:
        seconds = time.monotonic() - started
        self._observer.attempt(target.provider, target.model, outcome, seconds)
        on_attempt(Attempt(target.provider, target.model, outcome, seconds * 1000))


class _Stream:
    """Chunks of a started stream, reporting how it ended.

    A class because closing an async generator that was never iterated would skip its cleanup.
    """

    def __init__(
        self,
        router: Router,
        target: Target,
        upstream: AsyncIterator[dict[str, Any]],
        first: dict[str, Any],
        permit: Permit,
        started: float,
        on_attempt: OnAttempt,
    ) -> None:
        self._router = router
        self._target = target
        self._upstream = upstream
        self._first: dict[str, Any] | None = first
        self._permit = permit
        self._started = started
        self._on_attempt = on_attempt
        self._done = False

    def __aiter__(self) -> _Stream:
        return self

    async def __anext__(self) -> dict[str, Any]:
        if self._done:
            raise StopAsyncIteration
        if self._first is not None:
            first, self._first = self._first, None
            return first
        try:
            return await anext(self._upstream)
        except StopAsyncIteration:
            self._done = True
            self._permit.success()
            self._router._attempted(self._target, "ok", self._started, self._on_attempt)
            raise
        except ProviderError as error:
            self._done = True
            self._router._record_failure(
                self._target, error, self._permit, self._started, self._on_attempt
            )
            raise
        except BaseException:
            await self.aclose()
            raise

    async def aclose(self) -> None:
        if self._done:
            return
        self._done = True
        self._permit.release()
        self._router._attempted(self._target, "ok", self._started, self._on_attempt)
        await _close(self._upstream)


async def _close(upstream: AsyncIterator[dict[str, Any]]) -> None:
    if aclose := getattr(upstream, "aclose", None):
        await aclose()


def _is_unhealthy(error: ProviderError) -> bool:
    return error.status is None or error.status in (408, 429) or error.status >= 500


def _worth_repeating(error: ProviderError) -> bool:
    """Rate limits, bad credentials and missing models will not clear up within a backoff."""
    return error.status is None or error.status in (408, 409) or error.status >= 500
