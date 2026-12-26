"""Admin endpoints of the evaluation lab."""

from __future__ import annotations

from collections.abc import Awaitable
from typing import Annotated, Any, TypeVar

import orjson
from fastapi import APIRouter, Depends, Request, Response
from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from redis.exceptions import RedisError

from gateway.admin import NO_STORE, admin_gateway, in_time
from gateway.errors import APIError
from gateway.evals.runner import Plan, Runner
from gateway.types import NANO_PER_USD

T = TypeVar("T")


def _unique(values: list[str]) -> list[str]:
    if len(set(values)) != len(values):
        raise ValueError("must not repeat an entry")
    return values


Ids = Annotated[list[str], Field(min_length=1, max_length=100), AfterValidator(_unique)]


class PlanBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    suites: Ids
    candidates: Ids
    repeats: int = Field(default=1, ge=1)


class RunBody(PlanBody):
    budget_usd: float = Field(gt=0, allow_inf_nan=False)


def lab(request: Request, _: object = Depends(admin_gateway)) -> Runner:
    runner: Runner | None = request.app.state.evals
    if runner is None:
        raise APIError(
            404, "not_found", "The evaluation lab is not enabled: set evals.team.", NO_STORE
        )
    return runner


def invalid(message: str) -> APIError:
    return APIError(400, "invalid_request", message, NO_STORE)


def make_plan(runner: Runner, body: PlanBody) -> Plan:
    for name, wanted, known in (
        ("suites", body.suites, runner.suites),
        ("candidates", body.candidates, runner.candidates),
    ):
        for i, id in enumerate(wanted):
            if id not in known:
                raise invalid(f"{name}.{i}: unknown id {id[:100]!r}")
    if body.repeats > runner.config.max_repeats:
        raise invalid(f"repeats: at most {runner.config.max_repeats}")
    return Plan(
        [runner.suites[i] for i in body.suites],
        [runner.candidates[i] for i in body.candidates],
        body.repeats,
    )


async def stored(call: Awaitable[T]) -> T:
    try:
        return await in_time(call)
    except (RedisError, TimeoutError) as e:
        raise APIError(503, "evals_unavailable", "Eval runs are unavailable.", NO_STORE) from e


def answer(value: Any, status: int = 200) -> Response:
    # Details run to megabytes; FastAPI's own encoding would block the event loop for them.
    return Response(orjson.dumps(value), status, NO_STORE, "application/json")


def found(run: dict[str, Any] | None) -> dict[str, Any]:
    if run is None:
        raise APIError(404, "run_not_found", "No such eval run.", NO_STORE)
    return run


router = APIRouter(prefix="/admin/evals", tags=["evals"])


@router.get("")
async def show_lab(runner: Runner = Depends(lab)) -> Response:
    running, runs = await stored(runner.store.recent())
    return answer(
        {
            "team": runner.team.name,
            "simulated": runner.config.simulated,
            "running_run_id": running,
            "suites": [suite.public() for suite in runner.suites.values()],
            "candidates": [
                {
                    "id": candidate.id,
                    "provider": candidate.target.provider,
                    "model": candidate.target.model,
                    "ready": candidate.ready,
                    "input_usd_per_mtok": candidate.target.input_usd_per_mtok,
                    "output_usd_per_mtok": candidate.target.output_usd_per_mtok,
                }
                for candidate in runner.candidates.values()
            ],
            "limits": {
                "max_repeats": runner.config.max_repeats,
                "max_budget_usd": runner.config.max_budget_usd,
            },
            "runs": runs,
        }
    )


@router.post("/estimate")
async def estimate(body: PlanBody, runner: Runner = Depends(lab)) -> Response:
    plan = make_plan(runner, body)
    cost = plan.max_cost_nano() / NANO_PER_USD
    return answer({"requests": plan.total, "max_cost_usd": cost})


@router.post("/runs")
async def start(body: RunBody, runner: Runner = Depends(lab)) -> Response:
    plan = make_plan(runner, body)
    if body.budget_usd > runner.config.max_budget_usd:
        raise invalid(f"budget_usd: at most {runner.config.max_budget_usd:g}")
    for i, candidate in enumerate(plan.candidates):
        if not candidate.ready:
            raise invalid(f"candidates.{i}: {candidate.target.provider} has no API key")
    summary = await stored(runner.start(plan, body.budget_usd))
    if summary is None:
        raise APIError(409, "run_in_progress", "Another eval run is in progress.", NO_STORE)
    return answer(summary, 201)


@router.post("/runs/{run_id}/cancel")
async def cancel(run_id: str, runner: Runner = Depends(lab)) -> Response:
    return answer(found(await stored(runner.cancel(run_id))))


@router.get("/runs/{run_id}")
async def detail(run_id: str, runner: Runner = Depends(lab)) -> Response:
    return answer(found(await stored(runner.store.detail(run_id))))
