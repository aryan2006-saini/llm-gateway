"""API behind the console, and the console's static files."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import os
import time
from collections.abc import Awaitable
from pathlib import Path, PurePosixPath
from typing import Annotated, Any, TypeVar

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import RedirectResponse
from redis.exceptions import RedisError
from starlette.exceptions import HTTPException
from starlette.staticfiles import StaticFiles

from gateway.core import Gateway
from gateway.errors import APIError

T = TypeVar("T")

NO_STORE = {"cache-control": "no-store"}
REDIS_TIMEOUT_SECONDS = 2  # the console polls; a late answer is as good as none
USAGE_FIELDS = (
    "period",
    "spent_usd",
    "reserved_usd",
    "remaining_usd",
    "requests_available",
    "tokens_available",
)
CONSOLE_DIR = Path(__file__).resolve().parent.parent / "console" / "dist"
CONSOLE_HEADERS = {
    # Radix UI adds <style> elements at runtime, hence the inline styles. Scripts stay strict.
    "content-security-policy": (
        "default-src 'self'; style-src 'self' 'unsafe-inline'; "
        "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    ),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
}


def enabled_gateway(request: Request) -> Gateway:
    gw: Gateway = request.app.state.gateway
    if gw.config.admin_key_sha256 is None:
        raise APIError(404, "not_found", "The admin API and console are not enabled.", NO_STORE)
    return gw


def admin_gateway(request: Request, gw: Gateway = Depends(enabled_gateway)) -> Gateway:
    scheme, _, key = request.headers.get("authorization", "").partition(" ")
    digest = hashlib.sha256(key.strip().encode()).hexdigest()
    matches = hmac.compare_digest(digest, gw.config.admin_key_sha256 or "")
    if scheme.lower() != "bearer" or not matches:
        raise APIError(401, "invalid_api_key", "Missing or unknown admin key.", NO_STORE)
    return gw


async def in_time(call: Awaitable[T]) -> T:
    async with asyncio.timeout(REDIS_TIMEOUT_SECONDS):
        return await call


api = APIRouter(prefix="/admin", tags=["admin"])


@api.get("/state")
async def state(response: Response, gw: Gateway = Depends(admin_gateway)) -> dict[str, Any]:
    response.headers.update(NO_STORE)
    config = gw.config
    usages: list[dict[str, Any] | None]
    try:
        usages = [
            {field: usage[field] for field in USAGE_FIELDS}
            for usage in await in_time(gw.limiter.usage_many(config.teams))
        ]
        limiter_available = True
    except (RedisError, TimeoutError):
        usages = [None] * len(config.teams)
        limiter_available = False

    circuits = gw.router.states()  # of this replica only
    return {
        "generated_at": int(time.time() * 1000),
        "providers": [
            {
                "name": name,
                "type": provider.type,
                "circuit": circuits[name],
                "ready": provider.ready,
            }
            for name, provider in config.providers.items()
        ],
        "models": [
            {"alias": alias, "targets": [target.model_dump() for target in targets]}
            for alias, targets in config.models.items()
        ],
        "teams": [
            {
                "name": team.name,
                "models": [alias for alias in config.models if team.allows(alias)],
                "limits": {
                    "requests_per_minute": team.requests_per_minute,
                    "tokens_per_minute": team.tokens_per_minute,
                    "monthly_budget_usd": team.monthly_budget_usd,
                },
                "usage": usage,
            }
            for team, usage in zip(config.teams, usages, strict=True)
        ],
        "limiter_available": limiter_available,
    }


@api.get("/requests")
async def requests(
    response: Response,
    after: str | None = None,
    limit: Annotated[int, Query(ge=1, le=1000)] = 200,
    gw: Gateway = Depends(admin_gateway),
) -> dict[str, Any]:
    response.headers.update(NO_STORE)
    try:
        records, cursor = await in_time(gw.request_log.read(after, limit))
    except ValueError as e:
        raise APIError(400, "invalid_cursor", "after: not a valid cursor.", NO_STORE) from e
    except (RedisError, TimeoutError) as e:
        raise APIError(
            503, "request_log_unavailable", "The request log is unavailable.", NO_STORE
        ) from e
    return {"requests": records, "cursor": cursor}


site = APIRouter(
    prefix="/console", include_in_schema=False, dependencies=[Depends(enabled_gateway)]
)


@site.api_route("", methods=["GET", "HEAD"])
async def console_root() -> Response:
    return RedirectResponse("/console/", headers=CONSOLE_HEADERS)


@site.api_route("/{path:path}", methods=["GET", "HEAD"])
async def console(path: str, request: Request) -> Response:
    directory = Path(os.environ.get("GATEWAY_CONSOLE_DIR") or CONSOLE_DIR)
    if not (directory / "index.html").is_file():
        raise APIError(
            404,
            "console_not_built",
            "The console is not built. Run: cd console && npm ci && npm run build",
            CONSOLE_HEADERS | NO_STORE,
        )
    hashed = path.startswith("assets/")
    if not path or (not hashed and not PurePosixPath(path).suffix):
        path = "index.html"  # a client-side route
    try:
        # Refuses paths and symlinks that leave the directory, and answers conditional requests.
        files = StaticFiles(directory=directory)
        response = await files.get_response(path, request.scope)
    except (HTTPException, ValueError) as e:  # ValueError: a null byte in the path
        raise APIError(404, "not_found", "No such file.", CONSOLE_HEADERS | NO_STORE) from e
    response.headers.update(CONSOLE_HEADERS)
    response.headers["cache-control"] = (
        "public, max-age=31536000, immutable" if hashed else "no-cache"
    )
    return response


router = APIRouter()
router.include_router(api)
router.include_router(site)
