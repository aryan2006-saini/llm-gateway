"""Runs test cases against pinned provider models, through the same path as any other request."""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import anyio
from opentelemetry import trace
from redis.exceptions import RedisError

from gateway.call import Call, ChatRequest, estimate_tokens
from gateway.config import EvalsConfig
from gateway.core import Gateway
from gateway.errors import APIError
from gateway.evals.stats import summarise
from gateway.evals.store import Store
from gateway.evals.suites import Case, Suite, load_suites
from gateway.tracing import get_tracer
from gateway.types import NANO_PER_USD, AllTargetsFailed, Target

log = logging.getLogger("gateway")

SYNC_SECONDS = 0.5
SYNC_TIMEOUT_SECONDS = 5
STOP_GRACE_SECONDS = 10  # for requests under way when a run is cancelled
CLOSE_GRACE_SECONDS = 2  # the same when the gateway shuts down
MAX_WAIT_SECONDS = 600  # one request, on rate limits
UPSTREAM_WAIT_SECONDS = 5  # after a provider's 429 without a Retry-After
LIMITER_WAIT_SECONDS = 2  # after Redis could not be reached
MAX_OUTPUT_CHARS = 2000


@dataclass(frozen=True)
class Candidate:
    """One provider and model. `alias` is only the name the request log files it under."""

    alias: str
    target: Target
    ready: bool

    @property
    def id(self) -> str:
        return f"{self.target.provider}/{self.target.model}"


@dataclass(frozen=True)
class Job:
    number: int
    suite: str
    case: Case
    candidate: Candidate
    repeat: int

    def request(self) -> ChatRequest:
        return ChatRequest(
            model=self.candidate.alias,
            messages=self.case.prompt,
            max_tokens=self.case.max_tokens,
            temperature=0,  # the adapters drop it for models that refuse it
        )

    def max_cost_nano(self) -> int:
        """What the limiter holds for it: a high guess of the input, and all of the output."""
        tokens = estimate_tokens({"messages": self.case.prompt})
        return self.candidate.target.cost_nano(tokens, self.case.max_tokens)


@dataclass(frozen=True)
class Plan:
    suites: list[Suite]
    candidates: list[Candidate]
    repeats: int

    @property
    def total(self) -> int:
        return sum(len(s.cases) for s in self.suites) * len(self.candidates) * self.repeats

    def jobs(self) -> Iterator[Job]:
        """Every candidate gets a case before the next case starts, so that a run that ends early
        has asked all of them the same questions."""
        number = 0
        for repeat in range(1, self.repeats + 1):
            for suite in self.suites:
                for case in suite.cases:
                    for candidate in self.candidates:
                        yield Job(number, suite.id, case, candidate, repeat)
                        number += 1

    def max_cost_nano(self) -> int:
        return sum(job.max_cost_nano() for job in self.jobs())


class Runner:
    """The lab of one gateway replica."""

    def __init__(self, gw: Gateway, config: EvalsConfig) -> None:
        self.gw = gw
        self.config = config
        self.team = next(t for t in gw.config.teams if t.name == config.team)
        self.suites = load_suites()
        self.candidates: dict[str, Candidate] = {}
        for alias, targets in gw.targets.items():
            for target in targets if self.team.allows(alias) else ():
                ready = gw.config.providers[target.provider].ready
                candidate = Candidate(alias, target, ready)
                self.candidates.setdefault(candidate.id, candidate)
        self.store = Store(gw.redis)
        self._run: Run | None = None
        self._task: asyncio.Task[None] | None = None

    def make_call(self, job: Job) -> Call:
        attributes = {
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": job.candidate.alias,
            "gateway.team": self.team.name,
            "gateway.eval.case": job.case.id,
        }
        span = get_tracer().start_span(f"chat {job.candidate.alias}", attributes=attributes)
        return Call(self.gw, self.team, job.request(), span, [job.candidate.target])

    async def start(self, plan: Plan, budget_usd: float) -> dict[str, Any] | None:
        """None if a run is in progress, on this replica or another."""
        run = Run(self, plan, budget_usd)
        cases = [c.public(s.id) for s in plan.suites for c in s.cases]
        summary = run.summary()
        if not await self.store.create(summary, cases):
            return None
        self._run = run
        self._task = asyncio.create_task(run.execute())
        return summary

    async def cancel(self, run_id: str) -> dict[str, Any] | None:
        summary = await self.store.summary(run_id)
        if summary is None or summary["status"] != "running":
            return summary
        # The replica that works on the run, if it is another one, sees this at its next sync.
        await self.store.request_cancel(run_id)
        if self._run and self._run.id == run_id and self._task:
            self._run.stop("cancelled")
            await asyncio.wait([self._task], timeout=1)
        return await self.store.summary(run_id)

    async def aclose(self) -> None:
        run, task = self._run, self._task
        if not run or not task or task.done():
            return
        run.stop("interrupted", "The gateway was shut down.")
        if not (await asyncio.wait([task], timeout=CLOSE_GRACE_SECONDS))[0]:
            run.abort()
            if not (await asyncio.wait([task], timeout=SYNC_TIMEOUT_SECONDS))[0]:
                task.cancel()
                await asyncio.wait([task])


class Run:
    def __init__(self, runner: Runner, plan: Plan, budget_usd: float) -> None:
        self.runner, self.plan = runner, plan
        self.id = f"eval_{uuid.uuid4().hex[:16]}"
        self.created_at = int(time.time() * 1000)
        self.finished_at: int | None = None
        self.budget_usd = budget_usd
        self.status = "running"
        self.error: str | None = None
        self.results: dict[int, dict[str, Any]] = {}
        self._unsaved: dict[int, dict[str, Any]] = {}
        self._jobs = plan.jobs()
        self._outcome: tuple[str, str | None] | None = None
        self._workers: list[asyncio.Task[None]] = []
        self._stopped = asyncio.Event()
        self._finished = asyncio.Event()
        self._changed = asyncio.Event()  # replaced whenever it is set
        self._budget_nano = round(budget_usd * NANO_PER_USD)
        self._spent_nano = 0
        self._held_nano = 0
        self._active = 0
        self._resume_at: dict[str, float] = {}  # "" for the team, else a provider
        self._circuit_deadline: dict[str, float] = {}  # by provider, until it answers again

    def summary(self) -> dict[str, Any]:
        suites = [s.id for s in self.plan.suites]
        candidates = [c.id for c in self.plan.candidates]
        return {
            "id": self.id,
            "status": self.status,
            "simulated": self.runner.config.simulated,
            "created_at": self.created_at,
            "finished_at": self.finished_at,
            "suites": suites,
            "suite_versions": {s.id: s.version for s in self.plan.suites},
            "candidates": candidates,
            "repeats": self.plan.repeats,
            "done": len(self.results),
            "total": self.plan.total,
            "spent_usd": self._spent_nano / NANO_PER_USD,
            "budget_usd": self.budget_usd,
            "error": self.error,
            **summarise(suites, candidates, list(self.results.values())),
        }

    def stop(self, status: str, error: str | None = None) -> None:
        """Start nothing new. The first reason counts."""
        if self._outcome is None:
            self._outcome = (status, error)
            self._stopped.set()
            self._notify()

    def abort(self) -> None:
        """Do not wait for the requests under way. They still settle."""
        for worker in self._workers:
            worker.cancel()

    async def execute(self) -> None:
        sync = asyncio.create_task(self._sync_until_finished())
        count = self.runner.config.concurrency
        self._workers = [asyncio.create_task(self._work()) for _ in range(count)]
        all_done = asyncio.create_task(asyncio.wait(self._workers))
        stopped = asyncio.create_task(self._stopped.wait())
        await asyncio.wait([all_done, stopped], return_when=asyncio.FIRST_COMPLETED)
        await asyncio.wait([all_done], timeout=STOP_GRACE_SECONDS)
        self.abort()
        await asyncio.wait([all_done])
        stopped.cancel()
        self._finished.set()
        await asyncio.wait([sync])  # never cut short: a late save would undo the final one

        complete = len(self.results) == self.plan.total
        self.status, self.error = ("done", None) if complete else self._outcome or ("failed", None)
        self.finished_at = int(time.time() * 1000)
        for attempt in range(3):
            try:
                async with asyncio.timeout(SYNC_TIMEOUT_SECONDS):
                    await self.runner.store.save(self.summary(), self._unsaved, release=True)
                return
            except (RedisError, OSError, TimeoutError) as e:
                log.error("could not store the end of eval run %s: %r", self.id, e)
                await asyncio.sleep(attempt * SYNC_SECONDS)

    async def _sync_until_finished(self) -> None:
        """Stores progress, keeps the lock and hears about a cancel on another replica."""
        failing = False
        while not await happens(self._finished, SYNC_SECONDS):
            batch = dict(self._unsaved)
            try:
                async with asyncio.timeout(SYNC_TIMEOUT_SECONDS):
                    owned, cancel = await self.runner.store.save(self.summary(), batch)
            except (RedisError, OSError, TimeoutError) as e:
                if not failing:
                    log.warning("eval run %s cannot be stored, will keep trying: %r", self.id, e)
                failing = True
                continue
            failing = False
            for number in batch:
                del self._unsaved[number]
            if not owned:
                self.stop("interrupted", "The run lost contact and another one was started.")
            elif cancel:
                self.stop("cancelled")

    async def _work(self) -> None:
        try:
            for job in self._jobs:
                result = await self._run_job(job)
                if result is None:
                    return
                self.results[job.number] = self._unsaved[job.number] = result
        except Exception as e:
            log.exception("eval run %s failed", self.id)
            self.stop("failed", f"Internal error: {type(e).__name__}.")

    async def _run_job(self, job: Job) -> dict[str, Any] | None:
        """None if the run stopped first."""
        provider, cost = job.candidate.target.provider, job.max_cost_nano()
        give_up_at = time.monotonic() + MAX_WAIT_SECONDS
        while True:
            resume_at = max(self._resume_at.get(key, 0) for key in ("", provider))
            await happens(self._stopped, resume_at - time.monotonic())
            if not await self._admit(cost):
                return None
            call = self.runner.make_call(job)
            error: APIError | None = None
            verdict, reason, output, truncated = "error", "", "", False
            try:
                response = await self._send(call)
                output, cut_off = read_reply(response)
                if cut_off and not output.strip():
                    # The lab's token limit ended it, so this says nothing about the answer.
                    reason = "Used up its output limit before it answered."
                else:
                    passed, reason = job.case.score(output)
                    verdict = "pass" if passed else "fail"
                    if cut_off:
                        reason += " The reply was cut off at the token limit."
                truncated = cut_off or len(output) > MAX_OUTPUT_CHARS
            except APIError as e:
                error = e
                reason = describe(e)
            except Exception as e:  # one bad reply must not end the run
                log.exception("eval case %s failed", job.case.id)
                verdict, reason = "error", f"Internal error: {type(e).__name__}."
            finally:
                self._held_nano -= cost
                self._spent_nano += call.cost_nano
                self._active -= 1
                self._notify()
            if error and error.code == "budget_exceeded":
                # Holds of this run may be all that is in the way: they shrink when they settle.
                if self._active:
                    await self._changed.wait()
                    continue
                self.stop("budget_reached", "The team's monthly budget is used up.")
                return None
            if error is None:
                self._circuit_deadline.pop(provider, None)
            elif call.attempts and call.attempts[-1].outcome == "circuit_open":
                wait = self._circuit_wait(provider)
            else:
                wait = wait_seconds(error)
            if error and wait:
                until = time.monotonic() + wait[1]
                if until < give_up_at:
                    key = provider if wait[0] == "provider" else ""
                    self._resume_at[key] = max(self._resume_at.get(key, 0), until)
                    continue
            return {
                "case_id": job.case.id,
                "suite": job.suite,
                "candidate": job.candidate.id,
                "repeat": job.repeat,
                "verdict": verdict,
                "reason": reason,
                "output": output[:MAX_OUTPUT_CHARS],
                "truncated": truncated,
                # The provider's own time: no queueing, retries or backoff.
                "latency_ms": call.attempts[-1].ms if call.attempts else 0,
                "input_tokens": call.tokens_in,
                "output_tokens": call.tokens_out,
                "cost_usd": call.cost_nano / NANO_PER_USD,
                "request_id": call.id,
            }

    def _circuit_wait(self, provider: str) -> tuple[str, float] | None:
        """Give a provider one chance to recover. If it stays down, its cases fail quickly."""
        now, cooldown = time.monotonic(), self.runner.gw.config.routing.breaker_cooldown_seconds
        deadline = self._circuit_deadline.setdefault(provider, now + 2.5 * cooldown)
        return ("provider", cooldown / 4) if now < deadline else None

    async def _send(self, call: Call) -> dict[str, Any]:
        gw = self.runner.gw
        gw.calls.add(call)
        with gw.metrics.inflight(call.team.name):
            try:
                with trace.use_span(call.span, end_on_exit=False):
                    await call.reserve()
                    routed = await call.route()
                assert routed.response is not None
                call.read_usage(routed.response)
                call.status = 200
                return routed.response
            except APIError as e:
                call.status, call.error_code = e.status, e.code
                raise
            except asyncio.CancelledError:
                call.status = 499
                if call.reservation:  # the provider may charge for what it was sent
                    call.target = call.targets[0]
                raise
            finally:
                with anyio.CancelScope(shield=True):
                    try:
                        await call.finish()
                    finally:
                        gw.calls.discard(call)

    async def _admit(self, cost_nano: int) -> bool:
        """Hold the worst case of one request, so that requests under way cannot overspend."""
        while not self._stopped.is_set():
            if self._spent_nano + self._held_nano + cost_nano <= self._budget_nano:
                self._held_nano += cost_nano
                self._active += 1
                return True
            if not self._active:
                self.stop(
                    "budget_reached", f"The next request could pass ${self.budget_usd:g} in total."
                )
                return False
            await self._changed.wait()
        return False

    def _notify(self) -> None:
        self._changed.set()
        self._changed = asyncio.Event()


async def happens(event: asyncio.Event, seconds: float) -> bool:
    """Whether the event is set, now or within this time."""
    if seconds > 0:
        try:
            await asyncio.wait_for(event.wait(), seconds)
        except TimeoutError:
            pass
    return event.is_set()


def read_reply(response: dict[str, Any]) -> tuple[str, bool]:
    """The visible text, and whether the token limit cut it off."""
    choice = response["choices"][0]
    message = choice["message"]
    text = message.get("content") or message.get("refusal") or ""
    if isinstance(text, list):
        text = "".join(part.get("text") or "" for part in text)
    if not isinstance(text, str):
        raise ValueError("the reply is not text")
    return text, choice.get("finish_reason") == "length"


def describe(error: APIError) -> str:
    cause = error.__cause__
    detail = str(cause) if isinstance(cause, AllTargetsFailed) else error.message
    return f"{error.code}: {' '.join(detail.split())[:300]}"


def wait_seconds(error: APIError) -> tuple[str, float] | None:
    """Who asks for a pause and for how long, if waiting can help."""
    if error.code == "limiter_unavailable":
        return "team", LIMITER_WAIT_SECONDS
    if error.code == "rate_limit_exceeded":
        return "team", float(error.headers.get("retry-after", 1))
    cause = error.__cause__
    if isinstance(cause, AllTargetsFailed) and cause.errors[-1].status == 429:
        return "provider", float(error.headers.get("retry-after", UPSTREAM_WAIT_SECONDS))
    return None
