"""HTTP API and process lifecycle."""

from __future__ import annotations

import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import anyio
import httpx
from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from opentelemetry import propagate, trace
from redis.asyncio import BlockingConnectionPool, Redis
from redis.exceptions import RedisError

from gateway import admin
from gateway.call import Call, ChatRequest, MeteredStream
from gateway.config import GatewayConfig, TeamConfig, load_config
from gateway.core import Gateway
from gateway.errors import APIError, error_body
from gateway.evals import api as evals_api
from gateway.evals.runner import Runner
from gateway.tracing import get_tracer, setup_tracing

log = logging.getLogger("gateway")


def create_app(
    config: GatewayConfig | None = None,
    *,
    redis: Redis | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        cfg = config or load_config(os.environ.get("GATEWAY_CONFIG", "config.yaml"))
        tracing = setup_tracing()
        # Bursts wait for a connection; the default pool would raise as if Redis were down.
        client = redis or Redis.from_pool(
            BlockingConnectionPool.from_url(cfg.redis_url, max_connections=50, timeout=5)
        )
        gw = Gateway(cfg, client, transport)
        app.state.gateway = gw
        app.state.evals = evals = Runner(gw, cfg.evals) if cfg.evals else None
        try:
            yield
        finally:
            if evals:
                await evals.aclose()
            await gw.aclose()
            if tracing:
                tracing.force_flush()

    # FastAPI would trace every request, polls and scrapes included, apart from the chat span.
    telemetry = {"tracing": False, "metrics": False, "logs": False}
    app = FastAPI(title="LLM Gateway", lifespan=lifespan, telemetry=telemetry)

    # Async although they await nothing: FastAPI runs plain functions in a thread pool.
    async def gateway(request: Request) -> Gateway:
        return request.app.state.gateway

    async def current_team(request: Request, gw: Gateway = Depends(gateway)) -> TeamConfig:
        return gw.authenticate(request)

    @app.exception_handler(APIError)
    async def on_api_error(_: Request, e: APIError) -> JSONResponse:
        return JSONResponse(error_body(e.status, e.code, e.message), e.status, e.headers)

    @app.exception_handler(RequestValidationError)
    async def on_invalid(request: Request, e: RequestValidationError) -> JSONResponse:
        first = e.errors()[0]
        where = ".".join(str(p) for p in first["loc"] if p != "body")
        message = f"{where}: {first['msg']}" if where else first["msg"]
        headers = admin.NO_STORE if request.url.path.startswith("/admin") else None
        return JSONResponse(error_body(400, "invalid_request", message), 400, headers)

    @app.post("/v1/chat/completions")
    async def chat(
        req: ChatRequest,
        request: Request,
        team: TeamConfig = Depends(current_team),
        gw: Gateway = Depends(gateway),
    ) -> Response:
        if req.model not in gw.targets or not team.allows(req.model):
            raise APIError(
                404, "model_not_found", f"Model {req.model!r} is not available to this team."
            )
        span = get_tracer().start_span(
            f"chat {req.model}",
            context=propagate.extract(request.headers),
            kind=trace.SpanKind.SERVER,
            attributes={
                "gen_ai.operation.name": "chat",
                "gen_ai.request.model": req.model,
                "gateway.team": team.name,
            },
        )
        call = Call(gw, team, req, span)
        gw.calls.add(call)
        inflight = gw.metrics.inflight(team.name)
        inflight.__enter__()

        async def close() -> None:
            inflight.__exit__(None, None, None)
            try:
                await call.finish()
            finally:
                gw.calls.discard(call)

        handed_over = False
        try:
            with trace.use_span(span, end_on_exit=False):
                await call.reserve()
                routed = await call.route()
            if req.stream:
                call.status = 499  # until the stream completes

                async def close_stream() -> None:
                    try:
                        if aclose := getattr(routed.chunks, "aclose", None):
                            await aclose()
                    finally:
                        await close()

                response = MeteredStream(
                    call.events(routed), headers=call.headers(routed), on_close=close_stream
                )
                handed_over = True
                return response
            assert routed.response is not None
            call.read_usage(routed.response)
            call.status = 200
            return JSONResponse(routed.response, headers=call.headers(routed))
        except APIError as e:
            call.status = e.status
            call.error_code = e.code
            e.headers.setdefault("x-request-id", call.id)
            raise
        finally:
            if not handed_over:
                with anyio.CancelScope(shield=True):
                    await close()

    @app.get("/v1/models")
    async def models(
        team: TeamConfig = Depends(current_team), gw: Gateway = Depends(gateway)
    ) -> dict[str, Any]:
        data = [
            {"id": alias, "object": "model", "created": 0, "owned_by": "llm-gateway"}
            for alias in gw.targets
            if team.allows(alias)
        ]
        return {"object": "list", "data": data}

    @app.get("/v1/usage")
    async def usage(
        team: TeamConfig = Depends(current_team), gw: Gateway = Depends(gateway)
    ) -> dict[str, Any]:
        try:
            return {"team": team.name, **await gw.limiter.usage(team)}
        except RedisError as e:
            raise APIError(503, "limiter_unavailable", "Rate limiter is unavailable.") from e

    app.include_router(admin.router)
    app.include_router(evals_api.router)

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz")
    async def readyz(gw: Gateway = Depends(gateway)) -> JSONResponse:
        try:
            await gw.limiter.ping()
        except RedisError:
            return JSONResponse({"status": "redis unavailable"}, 503)
        return JSONResponse({"status": "ready", "circuits": gw.router.states()})

    @app.get("/metrics", include_in_schema=False)
    async def metrics(gw: Gateway = Depends(gateway)) -> Response:
        # Read at scrape time, so every replica reports the shared total.
        try:
            teams = gw.config.teams
            for team, usage in zip(teams, await gw.limiter.usage_many(teams), strict=True):
                gw.metrics.budget(team.name, usage["spent_usd"], team.monthly_budget_usd)
        except RedisError as e:
            log.warning("budget metrics are stale: %s", e)
        body, content_type = gw.metrics.render()
        return Response(body, headers={"content-type": content_type})

    return app


app = create_app()
