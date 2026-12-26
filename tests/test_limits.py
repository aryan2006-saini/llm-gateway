import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from redis.asyncio import Redis
from redis.exceptions import ConnectionError as RedisConnectionError

from gateway.config import TeamConfig
from gateway.limits import Limiter
from gateway.types import NANO_PER_USD, LimitExceeded, Reservation

USD = NANO_PER_USD


def team(
    name: str = "alpha", *, usd: float = 1000, rpm: int = 1000, tpm: int = 100_000
) -> TeamConfig:
    return TeamConfig(
        name=name,
        api_key_sha256="0" * 64,
        monthly_budget_usd=usd,
        requests_per_minute=rpm,
        tokens_per_minute=tpm,
    )


@pytest.fixture
def limiter(redis_client: Redis) -> Limiter:
    return Limiter(redis_client, lease_seconds=60)


def travel(limiter: Limiter, seconds: float) -> None:
    limiter._clock_offset_ms += round(seconds * 1000)


async def travel_to(limiter: Limiter, redis: Redis, moment: datetime) -> None:
    seconds, micros = await redis.time()
    limiter._clock_offset_ms = round(moment.timestamp() * 1000) - seconds * 1000 - micros // 1000


async def acquire_many(
    limiter: Limiter, t: TeamConfig, n: int, tokens: int = 1, cost: int = 0
) -> tuple[list[Reservation], list[LimitExceeded]]:
    results = await asyncio.gather(
        *(limiter.acquire(t, tokens, cost) for _ in range(n)), return_exceptions=True
    )
    held = [r for r in results if isinstance(r, Reservation)]
    denied = [r for r in results if isinstance(r, LimitExceeded)]
    assert len(held) + len(denied) == n, results
    return held, denied


@pytest.mark.parametrize(
    ("limits", "kind", "admitted"),
    [
        ({"usd": 10}, "budget", 20),
        # Refilling enough for one more takes 6 s and 12 s, far longer than the burst.
        ({"rpm": 10}, "requests", 10),
        ({"tpm": 250}, "tokens", 2),
    ],
)
async def test_concurrent_requests_never_exceed_a_limit(limiter, limits, kind, admitted):
    held, denied = await acquire_many(limiter, team(**limits), 200, tokens=100, cost=USD // 2)
    assert len(held) == admitted
    assert {e.kind for e in denied} == {kind}


async def test_two_gateways_share_one_budget(limiter, redis_client):
    t = team(usd=10)
    results = await asyncio.gather(
        acquire_many(limiter, t, 50, cost=USD), acquire_many(Limiter(redis_client), t, 50, cost=USD)
    )
    assert sum(len(held) for held, _ in results) == 10


async def test_denied_request_consumes_nothing(limiter):
    t = team(usd=1, rpm=5, tpm=100)
    await limiter.acquire(t, 60, 0)
    before = await limiter.usage(t)
    for tokens, cost, kind in [(90, 0, "tokens"), (1, 2 * USD, "budget")]:
        with pytest.raises(LimitExceeded) as e:
            await limiter.acquire(t, tokens, cost)
        assert e.value.kind == kind
    after = await limiter.usage(t)
    assert after["requests_available"] == before["requests_available"] == 4
    assert after["reserved_usd"] == 0
    assert after["tokens_available"] - before["tokens_available"] <= 1  # refill only


async def test_retry_after_is_when_the_request_passes(limiter):
    t = team(rpm=7, tpm=1000)
    await acquire_many(limiter, t, 7)
    with pytest.raises(LimitExceeded) as e:
        await limiter.acquire(t, 1, 0)
    assert e.value.kind == "requests"
    assert e.value.retry_after == pytest.approx(60 / 7, abs=0.5)

    travel(limiter, e.value.retry_after - 1)
    with pytest.raises(LimitExceeded):
        await limiter.acquire(t, 1, 0)
    travel(limiter, 1)
    await limiter.acquire(t, 1, 0)


async def test_bucket_refills_continuously_up_to_capacity(limiter):
    t = team(tpm=600)
    await limiter.acquire(t, 600, 0)
    travel(limiter, 30)
    assert (await limiter.usage(t))["tokens_available"] == pytest.approx(300, abs=5)
    travel(limiter, 3600)
    assert (await limiter.usage(t))["tokens_available"] == 600


async def test_request_larger_than_the_bucket_can_never_pass(limiter):
    with pytest.raises(LimitExceeded, match="101 tokens") as e:
        await limiter.acquire(team(tpm=100), 101, 0)
    assert e.value.kind == "tokens"
    assert e.value.retry_after is None


async def test_settle_replaces_the_estimate_once(limiter):
    t = team(usd=10, tpm=1000)
    res = await limiter.acquire(t, 500, 4 * USD)
    assert (await limiter.usage(t))["reserved_usd"] == 4

    await asyncio.gather(*(limiter.settle(res, 100, USD) for _ in range(10)))
    usage = await limiter.usage(t)
    assert (usage["spent_usd"], usage["reserved_usd"], usage["remaining_usd"]) == (1, 0, 9)
    assert usage["tokens_available"] == pytest.approx(900, abs=20)


async def test_settling_zero_refunds_tokens_and_money(limiter):
    t = team(usd=1, tpm=100)
    res = await limiter.acquire(t, 100, USD)
    travel(limiter, 30)  # half refilled already: the refund must not overfill the bucket
    await limiter.settle(res, 0, 0)
    usage = await limiter.usage(t)
    assert usage["tokens_available"] == 100
    assert usage["remaining_usd"] == 1


async def test_underestimate_puts_the_bucket_in_debt(limiter):
    t = team(usd=1, tpm=100)
    res = await limiter.acquire(t, 50, USD // 2)
    await limiter.settle(res, 250, 2 * USD)
    usage = await limiter.usage(t)
    assert usage["tokens_available"] == pytest.approx(-150, abs=2)
    assert usage["spent_usd"] == 2
    assert usage["remaining_usd"] == 0


async def test_unsettled_reservation_expires(limiter):
    t = team(usd=1)
    res = await limiter.acquire(t, 1, USD)
    travel(limiter, 59)
    with pytest.raises(LimitExceeded):
        await limiter.acquire(t, 1, USD)
    travel(limiter, 2)
    second = await limiter.acquire(t, 1, USD)

    # The first request was slow, not dead: its real cost still counts, once.
    await limiter.settle(res, 1, USD // 4)
    await limiter.settle(res, 1, USD // 4)
    usage = await limiter.usage(t)
    assert (usage["spent_usd"], usage["reserved_usd"]) == (0.25, 1)
    await limiter.settle(second, 1, USD)
    assert (await limiter.usage(t))["spent_usd"] == 1.25


async def test_late_settle_before_any_sweep(limiter):
    t = team()
    res = await limiter.acquire(t, 1, USD)
    travel(limiter, 61)
    await limiter.settle(res, 1, USD)
    usage = await limiter.usage(t)
    assert (usage["spent_usd"], usage["reserved_usd"]) == (1, 0)


async def test_month_rollover(limiter, redis_client):
    t = team(usd=1)
    new_year = datetime(2028, 1, 1, tzinfo=UTC)
    await travel_to(limiter, redis_client, new_year - timedelta(seconds=20))
    december = await limiter.acquire(t, 1, USD)
    assert december.period == "2027-12"
    with pytest.raises(LimitExceeded) as e:
        await limiter.acquire(t, 1, 1)
    assert e.value.kind == "budget"
    assert e.value.retry_after == pytest.approx(20, abs=1)

    travel(limiter, e.value.retry_after)
    january = await limiter.acquire(t, 1, USD)
    assert january.period == "2028-01"
    await limiter.settle(december, 1, USD // 2)
    assert (await limiter.usage(t))["spent_usd"] == 0
    await travel_to(limiter, redis_client, new_year - timedelta(seconds=1))
    assert (await limiter.usage(t))["spent_usd"] == 0.5


@pytest.mark.parametrize(
    "day", ["2027-02-28", "2027-03-01", "2028-02-29", "2028-03-01", "2028-12-31", "2100-02-28"]
)
async def test_redis_and_python_agree_on_the_month(limiter, redis_client, day):
    await travel_to(limiter, redis_client, datetime.fromisoformat(f"{day}T12:00:00+00:00"))
    res = await limiter.acquire(team(), 1, USD)
    keys = {k.decode() for k in await redis_client.keys()}
    assert f"gateway:{{alpha}}:budget:{day[:7]}" in keys
    await limiter.settle(res, 1, USD)
    assert (await limiter.usage(team()))["spent_usd"] == 1


async def test_large_amounts_stay_exact(limiter, redis_client):
    t = team(usd=5_000_000, tpm=10**15)
    cost = 4_999_999_999_999_999  # one nano-dollar below the budget
    res = await limiter.acquire(t, 10**15, cost)
    await limiter.acquire(t, 0, 1)
    with pytest.raises(LimitExceeded):
        await limiter.acquire(t, 0, 1)
    await limiter.settle(res, 10**15, cost)
    [key] = await redis_client.keys("*:budget:*")
    assert await redis_client.hgetall(key) == {b"spent": str(cost).encode(), b"reserved": b"1"}


async def test_changed_limits_apply_immediately(limiter):
    await limiter.acquire(team(usd=1, rpm=10, tpm=1000), 500, USD)

    raised = team(usd=2, rpm=100, tpm=10_000)
    usage = await limiter.usage(raised)
    assert usage["requests_available"] == 90
    assert usage["tokens_available"] == pytest.approx(5000, abs=100)
    await limiter.acquire(raised, 4000, USD)

    lowered = team(usd=1, rpm=10, tpm=100)
    usage = await limiter.usage(lowered)
    assert usage["tokens_available"] == pytest.approx(10, abs=2)
    assert usage["remaining_usd"] == 0
    travel(limiter, 60)
    assert (await limiter.usage(lowered))["tokens_available"] == 100


async def test_raised_limit_speeds_up_an_empty_bucket(limiter):
    await limiter.acquire(team(rpm=1), 1, 0)
    raised = team(rpm=60)
    with pytest.raises(LimitExceeded) as e:
        await limiter.acquire(raised, 1, 0)
    assert e.value.retry_after <= 1
    travel(limiter, e.value.retry_after)
    await limiter.acquire(raised, 1, 0)


async def test_teams_are_isolated(limiter):
    a, b = team("alpha", usd=1, rpm=1), team("beta", usd=1, rpm=1)
    await limiter.acquire(a, 1, USD)
    with pytest.raises(LimitExceeded):
        await limiter.acquire(a, 1, USD)
    await limiter.acquire(b, 1, USD)


async def test_usage_of_many_teams_keeps_their_order(limiter, redis_client):
    teams = [team("c", usd=3), team("a", usd=1), team("b", usd=2)]
    await limiter.settle(await limiter.acquire(teams[1], 10, USD), 10, USD // 2)
    await limiter.acquire(teams[2], 10, USD)
    await redis_client.script_flush()  # as after a Redis restart
    many = await limiter.usage_many(teams)
    assert [u["budget_usd"] for u in many] == [3, 1, 2]
    assert [u["spent_usd"] for u in many] == [0, 0.5, 0]
    assert [u["reserved_usd"] for u in many] == [0, 0, 1]
    assert await limiter.usage_many([]) == []


async def test_every_key_expires_and_shares_the_team_slot(limiter, redis_client):
    res = await limiter.acquire(team(), 1, USD)
    await limiter.acquire(team(), 1, USD)
    await limiter.settle(res, 1, USD)
    ttl = {k.decode(): await redis_client.ttl(k) for k in await redis_client.keys()}
    assert len(ttl) == 3
    for key, seconds in ttl.items():
        assert "{alpha}" in key
        if key.endswith(":bucket"):
            assert 0 < seconds <= 121
        else:
            assert seconds > 31 * 86400


async def test_redis_failure_propagates():
    async with Redis(host="127.0.0.1", port=1, retry=None) as dead:
        with pytest.raises(RedisConnectionError):
            await Limiter(dead).acquire(team(), 1, 0)
        with pytest.raises(RedisConnectionError):
            await Limiter(dead).ping()
