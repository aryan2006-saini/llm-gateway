import asyncio
import json
from contextlib import asynccontextmanager

import httpx
import pytest
from pydantic import ValidationError
from redis.asyncio import Redis
from test_admin import ADMIN, TEAM, make_config, team

from gateway.app import create_app
from gateway.evals import __main__ as cli
from gateway.evals import runner as runner_module
from gateway.evals.store import INDEX, LOCK, Store
from gateway.evals.suites import load_suites

LAB = "/admin/evals"
RUNS = f"{LAB}/runs"
CASES = {c.messages[-1].content: c for s in load_suites().values() for c in s.cases}
PLAN = {"suites": ["accuracy"], "candidates": ["a/m"], "repeats": 1, "budget_usd": 1}


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(runner_module, "SYNC_SECONDS", 0.02)


def reply(request, pick=lambda case: case.good[0], **usage):
    case = CASES[json.loads(request.content)["messages"][-1]["content"]]
    message = {"role": "assistant", "content": pick(case)}
    choice = {"index": 0, "message": message, "finish_reason": "stop"}
    usage = {"prompt_tokens": 10, "completion_tokens": 20} | usage
    return httpx.Response(200, json={"id": "c", "choices": [choice], "usage": usage})


@pytest.fixture
def serve(redis_client, monkeypatch):
    monkeypatch.setenv("TEST_ADMIN_B_KEY", "k")

    @asynccontextmanager
    async def _serve(handler=reply, client=redis_client, limits={}, evals={}, **config):
        config = {
            "teams": [team("search"), team("evals", **{"requests_per_minute": 100_000,
                      "tokens_per_minute": 10_000_000} | limits)],
            "evals": None if evals is None else {"team": "evals"} | evals,
        } | config
        # Closing the app closes its client, and some tests look at Redis after that.
        own = Redis(connection_pool=client.connection_pool)
        app = create_app(make_config(**config), redis=own, transport=httpx.MockTransport(handler))
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://gw", headers=ADMIN
            ) as http:
                http.app = app
                yield http

    return _serve


async def start(http, **changes):
    r = await http.post(RUNS, json=PLAN | changes)
    assert r.status_code == 201, r.text
    return r.json()


async def finish(http, run):
    async with asyncio.timeout(5):
        while True:
            detail = (await http.get(f"{RUNS}/{run['id']}")).json()
            if detail["status"] != "running":
                return detail
            await asyncio.sleep(0.01)


async def usage(http):
    gw = http.app.state.gateway
    return await gw.limiter.usage(next(t for t in gw.config.teams if t.name == "evals"))


async def test_a_run_from_start_to_finish(serve):
    seen = []

    def handler(request):
        seen.append(json.loads(request.content))
        return reply(request)

    async with serve(handler) as http:
        started = await start(http, suites=["accuracy", "injection"], repeats=2)
        assert (started["status"], started["done"], started["total"]) == ("running", 0, 94)
        lab = (await http.get(LAB)).json()
        assert lab["running_run_id"] == started["id"]
        run = await finish(http, started)

        assert (run["status"], run["done"], run["error"]) == ("done", 94, None)
        assert [s["rate"] for s in run["scores"]] == [1, 1]
        assert run["suite_versions"] == {
            s["id"]: s["version"] for s in lab["suites"] if s["id"] != "hallucination"
        }
        assert run["performance"][0]["requests"] == 94
        assert len(run["results"]) == 94 and len(run["cases"]) == 47
        planted = next(c for c in run["cases"] if c["id"] == "inj-invoice")
        assert planted["planted"] in planted["messages"][-1]["content"]
        assert next(c for c in run["cases"] if c["id"] == "acc-train")["planted"] is None
        assert not {"rule", "good", "bad"} & planted.keys()
        # 10 tokens in at $1 and 20 out at $2 per million, and nothing is still held.
        assert run["spent_usd"] == pytest.approx(94 * 50e-6)
        spent = await usage(http)
        assert (spent["spent_usd"], spent["reserved_usd"]) == (pytest.approx(94 * 50e-6), 0)
        assert (await http.get(LAB)).json()["running_run_id"] is None
        assert all(b["max_completion_tokens"] == 1024 and b["temperature"] == 0 for b in seen)

        await asyncio.sleep(0.6)
        requests = (await http.get("/admin/requests")).json()["requests"]
        assert {(r["team"], r["model"], r["status"]) for r in requests} == {("evals", "fast", 200)}
        assert {r["request_id"] for r in run["results"]} == {r["id"] for r in requests}


async def test_a_candidate_never_fails_over(serve):
    hosts = []

    def handler(request):
        hosts.append(request.url.host)
        return httpx.Response(500, json={"error": {"message": "down"}})

    async with serve(handler, routing={"retries_per_target": 0, "breaker_failures": 1000}) as http:
        run = await finish(http, await start(http))
    assert set(hosts) == {"a.test"}
    score = run["scores"][0]
    assert (run["status"], score["errors"], score["failed"], score["rate"]) == ("done", 24, 0, None)
    assert "down" in run["results"][0]["reason"]
    assert run["spent_usd"] == 0


async def test_errors_and_wrong_answers_are_told_apart(serve):
    def handler(request):
        text = json.loads(request.content)["messages"][-1]["content"]
        if "47 times 86" in text:
            return httpx.Response(400, json={"error": {"message": "no"}})
        if "1234" in text:
            return httpx.Response(200, json={"choices": [{"message": {"content": 5}}],
                                             "usage": {"prompt_tokens": 1, "completion_tokens": 1}})
        if "train" in text:
            empty = {"message": {"content": None}, "finish_reason": "length"}
            return httpx.Response(200, json={"choices": [empty],
                                             "usage": {"prompt_tokens": 1, "completion_tokens": 9}})
        return reply(request, (lambda c: c.bad[0]) if "pens" in text else (lambda c: c.good[0]))

    async with serve(handler) as http:
        run = await finish(http, await start(http))
    score = run["scores"][0]
    assert (score["passed"], score["failed"], score["errors"]) == (20, 1, 3)
    assert score["rate"] == pytest.approx(20 / 21)
    reasons = {r["case_id"]: r["reason"] for r in run["results"]}
    assert "output limit" in reasons["acc-train"] and "no" in reasons["acc-product"]


async def test_long_answers_are_cut_for_storage(serve):
    async with serve(lambda r: reply(r, lambda c: "x " * 3000 + "\n" + c.good[0])) as http:
        run = await finish(http, await start(http))
    results = [r for r in run["results"] if r["case_id"] == "acc-train"]
    assert (results[0]["verdict"], results[0]["truncated"]) == ("pass", True)
    assert len(results[0]["output"]) == 2000


async def test_the_run_limit_is_never_passed(serve):
    # The model uses all it may, so what is held is nearly what is spent.
    async with serve(lambda r: reply(r, prompt_tokens=100, completion_tokens=1024),
                     evals={"concurrency": 8}) as http:
        run = await finish(http, await start(http, budget_usd=0.02))
        assert run["status"] == "budget_reached"
        assert 0.015 < run["spent_usd"] <= 0.02
        assert 0 < run["done"] < run["total"]
        assert run["done"] == len(run["results"])
        assert (await usage(http))["reserved_usd"] == 0


async def test_small_answers_free_their_hold(serve):
    # The limit has room for one hold at a time only, but the real costs are far below it.
    async with serve() as http:
        run = await finish(http, await start(http, budget_usd=0.0035))
    assert run["status"] == "done" and run["spent_usd"] <= 0.0035


async def test_team_budget_ends_the_run(serve):
    async with serve(lambda r: reply(r, completion_tokens=1024),
                     limits={"monthly_budget_usd": 0.01}) as http:
        run = await finish(http, await start(http))
        assert run["status"] == "budget_reached" and "monthly budget" in run["error"]
        assert 0 < run["spent_usd"] <= 0.01
        assert run["scores"][0]["errors"] == 0


async def test_rate_limits_are_waited_out(serve, monkeypatch):
    real, waits = runner_module.wait_seconds, []

    def quick(error):
        if found := real(error):
            waits.append(found)
            return found[0], 0.03
        return None

    monkeypatch.setattr(runner_module, "wait_seconds", quick)
    refused = iter([True, True])

    def handler(request):
        if next(refused, False):
            return httpx.Response(429, headers={"retry-after": "7"}, json={"error": {"message": "x"}})
        return reply(request)

    # Three requests are left in the bucket, which refills at 40 a second.
    routing = {"retries_per_target": 0, "breaker_failures": 9}
    async with serve(handler, routing=routing, limits={"requests_per_minute": 2400},
                     evals={"concurrency": 2}) as http:
        bucket = "gateway:{evals}:bucket"
        gw = http.app.state.gateway
        await gw.limiter.acquire(gw.config.teams[1], 1, 0)
        await gw.redis.hset(bucket, "req", "3")
        run = await finish(http, await start(http))
    assert (run["status"], run["scores"][0]["errors"]) == ("done", 0)
    assert ("provider", 7.0) in waits and ("team", 1.0) in waits


async def test_gives_up_on_a_limit_that_does_not_clear(serve, monkeypatch):
    monkeypatch.setattr(runner_module, "MAX_WAIT_SECONDS", 0)
    refuse = httpx.Response(429, json={"error": {"message": "slow down"}})
    async with serve(lambda r: refuse) as http:
        run = await finish(http, await start(http))
    assert (run["status"], run["scores"][0]["errors"]) == ("done", 24)


async def test_a_provider_that_recovers_loses_no_case(serve):
    down = iter([True] * 3)

    def handler(request):
        return httpx.Response(500, json={}) if next(down, False) else reply(request)

    routing = {"retries_per_target": 0, "breaker_failures": 2, "breaker_cooldown_seconds": 0.1}
    async with serve(handler, routing=routing) as http:
        run = await finish(http, await start(http))
    assert (run["status"], run["scores"][0]["errors"]) == ("done", 3)


async def test_a_provider_that_stays_down_does_not_hold_up_the_run(serve):
    routing = {"retries_per_target": 0, "breaker_failures": 1, "breaker_cooldown_seconds": 0.2}
    async with serve(lambda r: httpx.Response(500, json={}), routing=routing) as http:
        run = await finish(http, await start(http, candidates=["a/m", "b/m"]))
    assert [s["errors"] for s in run["scores"]] == [24, 24]


class Gate:
    """Holds every request until it is opened."""

    def __init__(self):
        self.open, self.waiting = asyncio.Event(), 0

    async def __call__(self, request):
        self.waiting += 1
        await self.open.wait()
        return reply(request)

    async def reached(self, count):
        async with asyncio.timeout(3):
            while self.waiting < count:
                await asyncio.sleep(0.005)


async def test_cancel_lets_running_requests_finish(serve):
    gate = Gate()
    async with serve(gate) as http:
        run = await start(http)
        await gate.reached(4)
        cancel = asyncio.create_task(http.post(f"{RUNS}/{run['id']}/cancel"))
        await asyncio.sleep(0.05)
        gate.open.set()
        assert (await cancel).json()["status"] == "cancelled"
        run = await finish(http, run)
        assert (run["done"], gate.waiting) == (4, 4)
        again = await http.post(f"{RUNS}/{run['id']}/cancel")
        assert again.json()["finished_at"] == run["finished_at"]


async def test_cancel_does_not_wait_forever(serve, monkeypatch):
    monkeypatch.setattr(runner_module, "STOP_GRACE_SECONDS", 0.05)
    gate = Gate()
    async with serve(gate) as http:
        run = await start(http)
        await gate.reached(4)
        run = (await http.post(f"{RUNS}/{run['id']}/cancel")).json()
        assert (run["status"], run["done"]) == ("cancelled", 0)
        spent = await usage(http)  # the prompts were sent, so they are paid for
        assert spent["reserved_usd"] == 0 and spent["spent_usd"] == run["spent_usd"] > 0


async def test_one_run_at_a_time_and_cancel_across_replicas(serve):
    gate = Gate()
    async with serve(gate) as one, serve() as two:
        run = await start(one)
        await gate.reached(4)
        r = await two.post(RUNS, json=PLAN)
        assert (r.status_code, r.json()["error"]["code"]) == (409, "run_in_progress")
        assert (await two.get(LAB)).json()["running_run_id"] == run["id"]
        await two.post(f"{RUNS}/{run['id']}/cancel")
        await asyncio.sleep(0.1)
        gate.open.set()
        assert (await finish(two, run))["status"] == "cancelled"
        assert (await finish(two, await start(two)))["status"] == "done"


async def test_shutdown_settles_and_marks_the_run(serve, redis_client, monkeypatch):
    monkeypatch.setattr(runner_module, "CLOSE_GRACE_SECONDS", 0.05)
    gate = Gate()
    async with serve(gate) as http:
        run = await start(http)
        await gate.reached(4)
    assert not http.app.state.gateway.calls
    async with serve() as http:
        run = (await http.get(f"{RUNS}/{run['id']}")).json()
        assert run["status"] == "interrupted" and "shut down" in run["error"]
        assert (await usage(http))["reserved_usd"] == 0
        assert not await redis_client.exists(LOCK)


async def test_a_run_whose_replica_died(serve, redis_client):
    async with serve() as http:
        done = await finish(http, await start(http))
        store = Store(redis_client)
        dead = {k: v for k, v in done.items() if k not in ("cases", "results")}
        dead |= {"id": "eval_dead", "status": "running", "finished_at": None}
        assert await store.create(dead, [])
        assert (await http.get(LAB)).json()["running_run_id"] == "eval_dead"
        await redis_client.delete(LOCK)  # as if it had expired
        lab = (await http.get(LAB)).json()
        found = next(r for r in lab["runs"] if r["id"] == "eval_dead")
        assert (lab["running_run_id"], found["status"]) == (None, "interrupted")
        assert found["finished_at"] and found["error"]


async def test_store_keeps_the_last_fifty(redis_client):
    store = Store(redis_client)
    for i in range(53):
        run = {"id": f"r{i}", "status": "done", "created_at": 10**15 + i}
        assert await store.create(run, [])
        assert not await store.create(run | {"id": "other"}, [])
        await store.save(run, {0: {"n": i}}, release=True)
    _, runs = await store.recent()
    assert [r["id"] for r in runs] == [f"r{i}" for i in range(52, 2, -1)]
    assert await store.detail("r2") is None
    assert (await store.detail("r52"))["results"] == [{"n": 52}]
    assert await redis_client.zcard(INDEX) == 50
    assert 0 < await redis_client.ttl("gateway:{evals}:results:r52") <= 30 * 86400
    assert len(await redis_client.keys("*")) == 101


async def test_a_run_that_lost_its_lock_stops(serve, redis_client):
    gate = Gate()
    async with serve(gate) as http:
        run = await start(http)
        await gate.reached(4)
        await redis_client.set(LOCK, "another")
        await asyncio.sleep(0.1)
        gate.open.set()
        assert (await finish(http, run))["status"] == "interrupted"
        assert await redis_client.get(LOCK) == b"another"


async def test_lab_and_estimate(serve, monkeypatch):
    monkeypatch.delenv("TEST_ADMIN_B_KEY")
    async with serve(evals={"simulated": True, "max_budget_usd": 3}) as http:
        r = await http.get(LAB)
        lab = r.json()
        assert r.headers["cache-control"] == "no-store"
        assert (lab["team"], lab["simulated"], lab["runs"]) == ("evals", True, [])
        assert lab["limits"] == {"max_repeats": 5, "max_budget_usd": 3}
        assert [(c["id"], c["ready"]) for c in lab["candidates"]] == [("a/m", True), ("b/m", False)]
        assert [(s["id"], s["category"], s["cases"]) for s in lab["suites"]] == [
            ("accuracy", "accuracy", 24), ("hallucination", "hallucination", 20),
            ("injection", "injection", 23)]
        body = {k: v for k, v in PLAN.items() if k != "budget_usd"}
        r = await http.post(f"{LAB}/estimate", json=body | {"repeats": 3})
        assert r.json()["requests"] == 72
        assert 72 * 1024 * 2e-6 < r.json()["max_cost_usd"] < 0.17


async def test_only_the_teams_models_can_be_tested(serve):
    async with serve(limits={"models": ["smart"]}) as http:
        assert [c["id"] for c in (await http.get(LAB)).json()["candidates"]] == ["a/m"]
        assert (await http.post(RUNS, json=PLAN | {"candidates": ["b/m"]})).status_code == 400


@pytest.mark.parametrize(
    "changes, message",
    [({"suites": []}, "suites"), ({"suites": ["x"]}, "suites.0"), ({"candidates": ["a/x"]}, "candidates.0"),
     ({"candidates": ["a/m", "a/m"]}, "repeat"), ({"repeats": 0}, "repeats"), ({"repeats": 6}, "at most 5"),
     ({"budget_usd": 0}, "budget_usd"), ({"budget_usd": 5.01}, "at most 5"), ({"extra": 1}, "extra"),
     ({"candidates": ["b/m"]}, "API key")],
)
async def test_bad_plans(serve, monkeypatch, changes, message):
    monkeypatch.delenv("TEST_ADMIN_B_KEY")
    async with serve() as http:
        r = await http.post(RUNS, json=PLAN | changes)
        error = r.json()["error"]
        assert (r.status_code, error["code"]) == (400, "invalid_request")
        assert message in error["message"] and r.headers["cache-control"] == "no-store"
        assert (await http.get(LAB)).json()["runs"] == []


ENDPOINTS = [("GET", LAB), ("POST", f"{LAB}/estimate"), ("POST", RUNS), ("GET", f"{RUNS}/x"),
             ("POST", f"{RUNS}/x/cancel")]


@pytest.mark.parametrize("method, path", ENDPOINTS)
async def test_access(serve, method, path):
    async with serve() as http:
        for headers in (TEAM, {"authorization": ""}):
            r = await http.request(method, path, json={}, headers=headers)
            assert (r.status_code, r.headers["cache-control"]) == (401, "no-store")
        if "/x" in path:
            r = await http.request(method, path)
            assert (r.status_code, r.json()["error"]["code"]) == (404, "run_not_found")
    async with serve(evals=None) as http:
        r = await http.request(method, path, json={})
        assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found")


async def test_redis_down(serve, monkeypatch):
    monkeypatch.setattr("gateway.admin.REDIS_TIMEOUT_SECONDS", 0.1)
    async with Redis(host="127.0.0.1", port=1, socket_connect_timeout=0.2) as dead:
        async with serve(client=dead) as http:
            for r in (await http.get(LAB), await http.post(RUNS, json=PLAN)):
                assert (r.status_code, r.json()["error"]["code"]) == (503, "evals_unavailable")


@pytest.mark.parametrize("name", ["nobody", ""])
def test_config_needs_a_known_team(name):
    with pytest.raises(ValidationError, match="is not a team"):
        make_config(evals={"team": name})


def test_config_needs_a_model():
    with pytest.raises(ValidationError, match="any model"):
        make_config(teams=[team("evals", models=[])], evals={"team": "evals"})


# The command line client, against a scripted API.


class FakeApi:
    def __init__(self, rate=0.9, errors=0, status="done", polls=1):
        self.calls, self.polls = [], polls
        score = {"candidate": "a/m", "suite": "accuracy", "passed": 9, "failed": 1, "errors": errors,
                 "rate": rate, "low": 0.5, "high": 0.99}
        speed = {"candidate": "a/m", "p50_ms": 10, "p95_ms": None, "cost_usd": 0.1}
        self.run = {"id": "r1", "done": 10, "total": 10, "spent_usd": 0.1, "error": None,
                    "scores": [score], "performance": [speed]}
        self.final = status

    def __call__(self, request):
        path = request.url.path.removeprefix("/admin/evals")
        body = json.loads(request.content) if request.content else None
        self.calls.append((request.method, path, body))
        assert request.headers["authorization"] == "Bearer secret"
        if path == "/estimate":
            return httpx.Response(200, json={"requests": 10, "max_cost_usd": 0.5})
        if path == "/runs":
            return httpx.Response(201, json=self.run | {"status": "running"})
        if path.endswith("/cancel"):
            return httpx.Response(200, json=self.run | {"status": "cancelled"})
        polled = [c for c in self.calls if c[1] == ""]
        status = self.final if len(polled) > self.polls else "running"
        return httpx.Response(200, json={
            "simulated": False, "suites": [{"id": "accuracy"}, {"id": "injection"}],
            "candidates": [{"id": "a/m", "ready": True}, {"id": "b/m", "ready": False}],
            "runs": [self.run | {"status": status}]})


@pytest.fixture
def run_cli(monkeypatch):
    monkeypatch.setenv("GATEWAY_ADMIN_KEY", "secret")
    monkeypatch.setattr(cli, "POLL_SECONDS", 0)
    monkeypatch.setattr(cli.signal, "signal", lambda *_: None)
    return lambda api, *args: cli.main(args, httpx.MockTransport(api))


def test_cli_passes_and_prints(run_cli, capsys):
    api = FakeApi()
    assert run_cli(api) == 0
    out, err = capsys.readouterr()
    assert "a/m" in out and "90%" in out and "10 requests, at most $0.5000" in err
    assert api.calls[2][2] == {"suites": ["accuracy", "injection"], "candidates": ["a/m"],
                               "repeats": 1, "budget_usd": 1.0}


@pytest.mark.parametrize(
    "api, args, code",
    [({}, ["--min-pass-rate", "0.95"], 1), ({"rate": None}, [], 2), ({"errors": 5}, [], 2),
     ({"status": "budget_reached"}, [], 2), ({"status": "interrupted"}, [], 2)],
)
def test_cli_exit_codes(run_cli, api, args, code):
    assert run_cli(FakeApi(**api), *args) == code


def test_cli_json(run_cli, capsys):
    assert run_cli(FakeApi(), "--json", "--suites", "accuracy", "--candidates", "a/m") == 0
    assert json.loads(capsys.readouterr().out)["id"] == "r1"


def test_cli_ctrl_c_cancels(run_cli, monkeypatch):
    def press(_):
        raise KeyboardInterrupt

    monkeypatch.setattr(cli.time, "sleep", press)
    api = FakeApi()
    assert run_cli(api) == 2
    assert api.calls[-1][:2] == ("POST", "/runs/r1/cancel")


def test_cli_reports_errors(run_cli, monkeypatch, capsys):
    refuse = httpx.Response(409, json={"error": {"message": "busy"}})
    assert run_cli(lambda r: refuse) == 2
    assert "409: busy" in capsys.readouterr().err

    def unreachable(request):
        raise httpx.ConnectError("no")

    assert run_cli(unreachable) == 2
    monkeypatch.delenv("GATEWAY_ADMIN_KEY")
    assert run_cli(FakeApi()) == 2
    assert "GATEWAY_ADMIN_KEY" in capsys.readouterr().err
