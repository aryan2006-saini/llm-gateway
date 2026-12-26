import hashlib
from contextlib import asynccontextmanager

import httpx
import pytest
import redis.asyncio
from conftest import free_port
from pydantic import ValidationError

from gateway.app import create_app
from gateway.config import GatewayConfig

ADMIN = {"authorization": "Bearer admin-key"}
TEAM = {"authorization": "Bearer key-search"}
ASK = {"model": "fast", "messages": [{"role": "user", "content": "SECRET"}], "max_tokens": 100}
NOWHERE = "/nowhere"


def sha(key):
    return hashlib.sha256(key.encode()).hexdigest()


def team(name, **changes):
    return {
        "name": name,
        "api_key_sha256": sha(f"key-{name}"),
        "monthly_budget_usd": 1,
        "requests_per_minute": 100,
        "tokens_per_minute": 100_000,
    } | changes


def make_config(**changes):
    tier = {"above_tokens": 1000, "input_usd_per_mtok": 3.0, "output_usd_per_mtok": 4.0}
    target = {"model": "m", "input_usd_per_mtok": 1.0, "output_usd_per_mtok": 2.0}
    return GatewayConfig(
        **{
            "routing": {"retries_per_target": 0, "breaker_failures": 1},
            "providers": {
                "a": {"type": "openai", "base_url": "http://a.test/v1"},
                "b": {
                    "type": "anthropic",
                    "base_url": "http://b.test",
                    "api_key_env": "TEST_ADMIN_B_KEY",
                },
            },
            "models": {
                "fast": [target | {"provider": "a"}, target | {"provider": "b"}],
                "smart": [target | {"provider": "a", "long_prompt": tier}],
            },
            "teams": [team("search"), team("support", models=["smart"])],
            "admin_key_sha256": sha("admin-key"),
        }
        | changes
    )


def answer(request):
    usage = {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30}
    message = {"role": "assistant", "content": "SECRET"}
    choice = {"index": 0, "message": message, "finish_reason": "stop"}
    return httpx.Response(200, json={"id": "c1", "choices": [choice], "usage": usage})


@pytest.fixture
def serve(redis_client):
    @asynccontextmanager
    async def _serve(handler=answer, client=redis_client, **config):
        app = create_app(
            make_config(**config), redis=client, transport=httpx.MockTransport(handler)
        )
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://gw") as http:
                http.gateway = app.state.gateway
                yield http

    return _serve


@pytest.fixture
def build(tmp_path, monkeypatch):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<title>console</title>")
    (dist / "favicon.svg").write_text("<svg/>")
    (dist / "assets/app-abc123.js").write_text("run()")
    (tmp_path / "secret.txt").write_text("SECRET")
    (tmp_path / "dist-private").mkdir()
    (tmp_path / "dist-private/secret.txt").write_text("SECRET")
    (dist / "link.txt").symlink_to(tmp_path / "secret.txt")
    monkeypatch.setenv("GATEWAY_CONSOLE_DIR", str(dist))
    return dist


@pytest.mark.parametrize("path", ["/admin/state", "/admin/requests"])
@pytest.mark.parametrize(
    "headers",
    [{}, TEAM, {"authorization": "Bearer "}, {"authorization": "Basic admin-key"},
     {"authorization": "admin-key"}, {"authorization": "Bearer Admin-Key"}],
)
async def test_needs_the_admin_key(serve, path, headers):
    async with serve() as http:
        r = await http.get(path, headers=headers)
        assert r.status_code == 401
        assert r.json()["error"]["code"] == "invalid_api_key"
        assert r.headers["cache-control"] == "no-store"


async def test_admin_key_is_not_a_team_key(serve):
    async with serve() as http:
        r = await http.post("/v1/chat/completions", json=ASK, headers=ADMIN)
        assert r.status_code == 401


@pytest.mark.parametrize("path", ["/admin/state", "/admin/requests", "/console", "/console/"])
async def test_off_without_an_admin_key(serve, build, path):
    async with serve(admin_key_sha256=None) as http:
        r = await http.get(path, headers=ADMIN)
        assert r.status_code == 404
        assert "not enabled" in r.json()["error"]["message"]


def test_admin_key_must_differ_from_team_keys():
    with pytest.raises(ValidationError, match="differ"):
        make_config(admin_key_sha256=sha("key-support"))


@pytest.mark.parametrize("bad", [sha(""), "admin-key", ""])
def test_unusable_admin_key_hash(bad):
    with pytest.raises(ValidationError):
        make_config(admin_key_sha256=bad)


def test_empty_team_key_is_rejected():
    with pytest.raises(ValidationError, match="empty key"):
        make_config(teams=[team("search", api_key_sha256=sha(""))])


async def test_state(serve, monkeypatch):
    monkeypatch.setenv("TEST_ADMIN_B_KEY", " ")
    async with serve() as http:
        await http.post("/v1/chat/completions", json=ASK, headers=TEAM)
        r = await http.get("/admin/state", headers=ADMIN)
        assert r.status_code == 200
        assert r.headers["cache-control"] == "no-store"
        state = r.json()
        assert state["providers"] == [
            {"name": "a", "type": "openai", "circuit": "closed", "ready": True},
            {"name": "b", "type": "anthropic", "circuit": "closed", "ready": False},
        ]
        assert [m["alias"] for m in state["models"]] == ["fast", "smart"]
        assert state["models"][0]["targets"][1] == {
            "provider": "b",
            "model": "m",
            "input_usd_per_mtok": 1.0,
            "output_usd_per_mtok": 2.0,
            "long_prompt": None,
        }
        assert state["models"][1]["targets"][0]["long_prompt"]["above_tokens"] == 1000
        search, support = state["teams"]
        assert search["models"] == ["fast", "smart"] and support["models"] == ["smart"]
        assert search["limits"] == {
            "requests_per_minute": 100,
            "tokens_per_minute": 100_000,
            "monthly_budget_usd": 1,
        }
        assert search["usage"]["spent_usd"] == pytest.approx(0.00005)
        assert search["usage"]["requests_available"] == 99
        assert set(search["usage"]) == {
            "period", "spent_usd", "reserved_usd", "remaining_usd",
            "requests_available", "tokens_available",
        }
        assert support["usage"]["spent_usd"] == 0
        assert state["limiter_available"] is True


async def test_state_shows_an_open_circuit(serve, monkeypatch):
    monkeypatch.setenv("TEST_ADMIN_B_KEY", "k")
    async with serve(lambda _: httpx.Response(500)) as http:
        await http.post("/v1/chat/completions", json=ASK, headers=TEAM)
        state = (await http.get("/admin/state", headers=ADMIN)).json()
        assert [p["circuit"] for p in state["providers"]] == ["open", "open"]


async def test_redis_down(serve):
    async with redis.asyncio.Redis(port=free_port(), retry=None) as dead:
        async with serve(client=dead) as http:
            r = await http.get("/admin/state", headers=ADMIN)
            assert r.status_code == 200
            assert r.json()["limiter_available"] is False
            assert [t["usage"] for t in r.json()["teams"]] == [None, None]
            r = await http.get("/admin/requests", headers=ADMIN)
            assert r.status_code == 503
            assert r.json()["error"]["code"] == "request_log_unavailable"
            assert r.headers["cache-control"] == "no-store"


async def test_requests_are_listed_without_their_content(serve):
    async with serve() as http:
        served = await http.post("/v1/chat/completions", json=ASK, headers=TEAM)
        await http.post("/v1/chat/completions", json=ASK | {"max_tokens": 10**6}, headers=TEAM)
        await http.gateway.request_log.aclose()  # flushes
        r = await http.get("/admin/requests", headers=ADMIN)
        assert r.headers["cache-control"] == "no-store"
        assert "SECRET" not in r.text
        ok, refused = r.json()["requests"]
        assert ok["id"] == served.headers["x-request-id"]
        assert (ok["team"], ok["model"], ok["status"], ok["provider"]) == (
            "search", "fast", 200, "a",
        )
        assert ok["cost_usd"] == pytest.approx(0.00005)
        assert (refused["status"], refused["error_code"]) == (413, "request_too_large")
        assert refused["provider"] is None
        assert r.json()["cursor"] == refused["cursor_id"]

        params = {"after": ok["cursor_id"], "limit": 1}
        newer = (await http.get("/admin/requests", params=params, headers=ADMIN)).json()
        assert newer["requests"] == [refused]


@pytest.mark.parametrize(
    ("params", "code"),
    [
        ({"after": "nonsense"}, "invalid_cursor"),
        ({"limit": 0}, "invalid_request"),
        ({"limit": 1001}, "invalid_request"),
    ],
)
async def test_bad_parameters(serve, params, code):
    async with serve() as http:
        r = await http.get("/admin/requests", params=params, headers=ADMIN)
        assert r.status_code == 400
        assert r.json()["error"]["code"] == code


async def test_console_files(serve, build):
    async with serve() as http:
        r = await http.get("/console")
        assert r.is_redirect and r.headers["location"] == "/console/"
        for path in ("/console/", "/console/index.html", "/console/requests/req_1"):
            r = await http.get(path)
            assert r.status_code == 200 and "<title>console</title>" in r.text
            assert r.headers["content-type"].startswith("text/html")
            assert r.headers["cache-control"] == "no-cache"
            assert r.headers["x-content-type-options"] == "nosniff"
            policy = r.headers["content-security-policy"]
            assert "default-src 'self'" in policy and "frame-ancestors 'none'" in policy
            assert "script-src" not in policy  # so scripts fall back to 'self'
        r = await http.get("/console/assets/app-abc123.js")
        assert "immutable" in r.headers["cache-control"]
        assert "javascript" in r.headers["content-type"]
        again = await http.get(
            "/console/assets/app-abc123.js", headers={"if-none-match": r.headers["etag"]}
        )
        assert again.status_code == 304
        r = await http.get("/console/favicon.svg")
        assert r.status_code == 200 and r.headers["cache-control"] == "no-cache"


@pytest.mark.parametrize(
    "path",
    [
        "/console/missing.js",
        "/console/assets/gone",
        "/console/assets/",
        "/console/..%2fsecret.txt",
        "/console/%2e%2e/secret.txt",
        "/console/..%2fdist-private%2fsecret.txt",
        "/console/assets/..%2f..%2fsecret.txt",
        "/console/%2fetc%2fpasswd",
        "/console//etc/passwd.txt",
        "/console/link.txt",
        "/console/a%00.txt",
    ],
)
async def test_console_does_not_leave_its_directory(serve, build, path):
    async with serve() as http:
        r = await http.get(path)
        assert "SECRET" not in r.text and "root:" not in r.text
        if "etc%2fpasswd" not in path:  # has no extension, so it is a client-side route
            assert r.status_code == 404
            assert r.headers.get("cache-control") != "public, max-age=31536000, immutable"


async def test_console_without_a_build(serve, monkeypatch):
    monkeypatch.setenv("GATEWAY_CONSOLE_DIR", NOWHERE)
    async with serve() as http:
        r = await http.get("/console/")
        assert r.status_code == 404
        assert "npm run build" in r.json()["error"]["message"]
