import asyncio

import pytest

from gateway.config import RoutingConfig
from gateway.router import CircuitBreaker, NullObserver, Router
from gateway.types import AllTargetsFailed, ProviderError, Target

A, B = Target("a", "model-a"), Target("b", "model-b")


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


class Recorder(NullObserver):
    def __init__(self):
        self.attempts, self.failovers, self.circuits = [], [], []

    def attempt(self, provider, model, outcome, seconds):
        assert seconds >= 0
        self.attempts.append((provider, outcome))

    def failover(self, from_provider, to_provider):
        self.failovers.append((from_provider, to_provider))

    def circuit(self, provider, state):
        self.circuits.append((provider, state))


class Fake:
    """Plays a script: an exception to raise, a value to return, or a list of stream items."""

    def __init__(self, name, *script):
        self.name, self.script, self.calls, self.closed = name, list(script), 0, 0

    def _next(self):
        self.calls += 1
        return self.script.pop(0) if len(self.script) > 1 else self.script[0]

    async def complete(self, model, body):
        step = self._next()
        if isinstance(step, asyncio.Event):
            await step.wait()
        if isinstance(step, Exception):
            raise step
        return {"from": self.name}

    async def stream(self, model, body):
        step = self._next()
        try:
            for item in step if isinstance(step, list) else [step]:
                if isinstance(item, asyncio.Event):
                    await item.wait()
                elif isinstance(item, Exception):
                    raise item
                else:
                    yield item
        finally:
            self.closed += 1

    async def aclose(self): ...


def error(status=None, retryable=True):
    return ProviderError("a", "boom", status=status, retryable=retryable)


def make(*providers, clock=None, **config):
    config = {"retries_per_target": 0, "backoff_seconds": 0} | config
    observer = Recorder()
    router = Router(
        {p.name: p for p in providers}, RoutingConfig(**config), observer, clock or Clock()
    )
    return router, observer


async def collect(chunks):
    return [c async for c in chunks]


async def test_first_target_serves():
    a, b = Fake("a", "ok"), Fake("b", "ok")
    router, seen = make(a, b)
    routed = await router.complete([A, B], {})
    assert (routed.target, routed.response, routed.failed) == (A, {"from": "a"}, [])
    assert b.calls == 0
    assert seen.attempts == [("a", "ok")]
    assert seen.failovers == []


async def test_retries_the_same_target_before_failing_over():
    a = Fake("a", error(500), "ok")
    router, seen = make(a, Fake("b", "ok"), retries_per_target=1)
    routed = await router.complete([A, B], {})
    assert routed.target == A
    assert [e.status for e in routed.failed] == [500]
    assert seen.attempts == [("a", "error"), ("a", "ok")]


async def test_backoff_grows_and_is_jittered(monkeypatch):
    slept = []

    async def sleep(seconds):
        slept.append(seconds)

    monkeypatch.setattr("gateway.router.asyncio.sleep", sleep)
    router, _ = make(Fake("a", error(500)), retries_per_target=2, backoff_seconds=1)
    with pytest.raises(AllTargetsFailed):
        await router.complete([A], {})
    assert 0.5 <= slept[0] <= 1 <= slept[1] <= 2


@pytest.mark.parametrize(
    ("status", "calls", "outcome"),
    [
        (None, 3, "error"),
        (503, 3, "error"),
        (504, 3, "timeout"),
        (429, 1, "rate_limited"),
        (401, 1, "error"),
        (404, 1, "error"),
    ],
)
async def test_failover(status, calls, outcome):
    a = Fake("a", error(status))
    router, seen = make(a, Fake("b", "ok"), retries_per_target=2)
    routed = await router.complete([A, B], {})
    assert routed.target == B
    assert a.calls == calls
    assert seen.attempts == [("a", outcome)] * calls + [("b", "ok")]
    assert seen.failovers == [("a", "b")]


async def test_caller_errors_are_not_failed_over():
    b = Fake("b", "ok")
    router, _ = make(Fake("a", error(400, retryable=False)), b, breaker_failures=1)
    with pytest.raises(ProviderError) as caught:
        await router.complete([A, B], {})
    assert caught.value.status == 400
    assert b.calls == 0
    assert router.states()["a"] == "closed"


async def test_all_targets_failed_lists_every_error():
    router, _ = make(Fake("a", error(500)), Fake("b", error(429)))
    with pytest.raises(AllTargetsFailed) as caught:
        await router.complete([A, B], {})
    assert [e.status for e in caught.value.errors] == [500, 429]


async def test_open_circuit_is_skipped_then_probed():
    clock = Clock()
    a = Fake("a", error(500), error(500), "ok")
    config = {"breaker_failures": 2, "breaker_cooldown_seconds": 30}
    router, seen = make(a, Fake("b", "ok"), clock=clock, **config)
    for _ in range(3):
        routed = await router.complete([A, B], {})
    assert a.calls == 2
    assert routed.failed[0].message == "circuit open"
    assert seen.attempts[-2:] == [("a", "circuit_open"), ("b", "ok")]
    assert router.states() == {"a": "open", "b": "closed"}

    clock.now = 30
    assert (await router.complete([A, B], {})).target == A
    assert seen.circuits == [("a", "open"), ("a", "half_open"), ("a", "closed")]


@pytest.mark.parametrize("status", [401, 403, 404])
async def test_misconfiguration_does_not_open_the_circuit(status):
    router, _ = make(Fake("a", error(status)), breaker_failures=1)
    with pytest.raises(AllTargetsFailed):
        await router.complete([A], {})
    assert router.states()["a"] == "closed"


@pytest.mark.parametrize("streaming", [False, True])
async def test_cancelled_probe_frees_the_slot(streaming):
    clock = Clock()
    hang = asyncio.Event()
    a = Fake("a", error(500), [hang] if streaming else hang, "ok")
    router, _ = make(a, clock=clock, breaker_failures=1)
    send = router.stream if streaming else router.complete
    with pytest.raises(AllTargetsFailed):
        await send([A], {})
    clock.now = 30
    probe = asyncio.create_task(send([A], {}))
    await asyncio.sleep(0)
    with pytest.raises(AllTargetsFailed, match="circuit open"):  # One probe at a time.
        await send([A], {})
    probe.cancel()
    with pytest.raises(asyncio.CancelledError):
        await probe
    assert (await send([A], {})).target == A
    assert router.states()["a"] == "closed"


async def test_stream_fails_over_before_the_first_chunk():
    a = Fake("a", [error(500)])
    router, seen = make(a, Fake("b", [{"n": 1}, {"n": 2}]))
    routed = await router.stream([A, B], {})
    assert routed.target == B
    assert await collect(routed.chunks) == [{"n": 1}, {"n": 2}]
    assert seen.attempts == [("a", "error"), ("b", "ok")]


async def test_empty_stream_fails_over():
    router, _ = make(Fake("a", []), Fake("b", [{"n": 1}]))
    assert (await router.stream([A, B], {})).target == B


async def test_failure_after_output_is_raised_and_counts():
    b = Fake("b", [{"n": 1}])
    router, seen = make(Fake("a", [{"n": 1}, error(502)]), b, breaker_failures=2)
    for state in ("closed", "open"):  # A good start must not reset the failure count.
        routed = await router.stream([A, B], {})
        received = []
        with pytest.raises(ProviderError):
            async for chunk in routed.chunks:
                received.append(chunk)
        assert received == [{"n": 1}]
        assert router.states()["a"] == state
    assert b.calls == 0
    assert seen.attempts == [("a", "error")] * 2


@pytest.mark.parametrize("read", [0, 1])
async def test_closing_a_stream_early_closes_the_upstream(read):
    a = Fake("a", [{"n": 1}, {"n": 2}])
    router, seen = make(a)
    routed = await router.stream([A], {})
    for _ in range(read):
        await anext(routed.chunks)
    await routed.chunks.aclose()
    assert a.closed == 1
    assert await collect(routed.chunks) == []
    assert seen.attempts == [("a", "ok")]


async def test_cancelling_a_reader_closes_the_upstream():
    a = Fake("a", [{"n": 1}, asyncio.Event()])
    router, _ = make(a)
    routed = await router.stream([A], {})
    reader = asyncio.create_task(collect(routed.chunks))
    await asyncio.sleep(0)
    reader.cancel()
    with pytest.raises(asyncio.CancelledError):
        await reader
    assert a.closed == 1


async def test_stream_probe_closes_the_circuit_on_first_output():
    clock = Clock()
    router, _ = make(
        Fake("a", [error(500)], [{"n": 1}, {"n": 2}]), clock=clock, breaker_failures=1
    )
    with pytest.raises(AllTargetsFailed):
        await router.stream([A], {})
    clock.now = 30
    await router.stream([A], {})
    assert router.states()["a"] == "closed"


def test_success_resets_the_failure_count():
    breaker = CircuitBreaker(2, 30, Clock())
    for _ in range(3):
        breaker.acquire().failure()
        breaker.acquire().success()
    assert breaker.state == "closed"


def test_failed_probe_reopens_for_a_full_cooldown():
    clock = Clock()
    breaker = CircuitBreaker(1, 30, clock)
    breaker.acquire().failure()
    clock.now = 30
    breaker.acquire().failure()
    clock.now = 59
    assert breaker.acquire() is None
    clock.now = 60
    assert breaker.acquire().probe


def test_late_verdicts_do_not_affect_a_new_state():
    clock = Clock()
    breaker = CircuitBreaker(1, 30, clock)
    slow, slower = breaker.acquire(), breaker.acquire()
    breaker.acquire().failure()
    slow.success()
    assert breaker.state == "open"
    clock.now = 30
    breaker.acquire()
    slower.failure()
    assert breaker.state == "half_open"
    assert breaker.acquire() is None
