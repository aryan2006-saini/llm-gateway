"""Per-team rate limits and monthly budgets, enforced atomically in Redis."""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

from redis.asyncio import Redis

from gateway.config import TeamConfig
from gateway.types import NANO_PER_USD, LimitExceeded, Reservation

# State per team:
#   bucket         hash  req/tok = tokens left, rpm/tpm = the capacities they relate to, ts = ms
#   budget:YYYY-MM hash  spent/reserved in nano-USD
#   leases:YYYY-MM zset  "id:cost" -> expiry in ms; 0 = expired and no longer counted as reserved,
#                        kept so that a late settle can still be recorded exactly once
_PRELUDE = """
local BUDGET_TTL = 40 * 86400

-- Lua may format large numbers in scientific notation, which HINCRBY and PEXPIRE reject.
local function int(n) return string.format('%.0f', n) end

local function now_ms(offset)
  local t = redis.call('TIME')
  return t[1] * 1000 + math.floor(t[2] / 1000) + offset
end

-- Refills at the stored limits, then rescales to the current ones: a full bucket stays full and
-- an empty one stays empty, so replicas with different configs during a rollout do no harm.
local function load_bucket(key, now, rpm, tpm)
  local b = redis.call('HMGET', key, 'req', 'tok', 'rpm', 'tpm', 'ts')
  if not b[1] then return {req = rpm, tok = tpm, rpm = rpm, tpm = tpm} end
  local old_rpm, old_tpm = tonumber(b[3]), tonumber(b[4])
  local minutes = math.max(0, now - b[5]) / 60000
  local req = math.min(old_rpm, b[1] + minutes * old_rpm)
  local tok = math.min(old_tpm, b[2] + minutes * old_tpm)
  rpm, tpm = rpm or old_rpm, tpm or old_tpm
  if rpm ~= old_rpm then req = req * rpm / old_rpm end
  if tpm ~= old_tpm then tok = tok * tpm / old_tpm end
  return {req = req, tok = tok, rpm = rpm, tpm = tpm}
end

-- Lives until it would be full again, plus one lease so that a settle still finds it.
local function save_bucket(key, now, b, lease)
  redis.call('HSET', key, 'req', string.format('%.17g', b.req),
    'tok', string.format('%.17g', b.tok), 'rpm', int(b.rpm), 'tpm', int(b.tpm), 'ts', int(now))
  local refill = math.max(1 - b.req / b.rpm, 1 - b.tok / b.tpm) * 60000
  redis.call('PEXPIRE', key, int(math.ceil(refill) + lease))
end

-- "YYYY-MM" in UTC (days-to-civil algorithm; Redis Lua has no os.date).
local function month(ms)
  local f = math.floor
  local z = f(ms / 86400000) + 719468
  local era = f(z / 146097)
  local doe = z - era * 146097
  local yoe = f((doe - f(doe / 1460) + f(doe / 36524) - f(doe / 146096)) / 365)
  local doy = doe - (365 * yoe + f(yoe / 4) - f(yoe / 100))
  local mp = f((5 * doy + 2) / 153)
  local m = mp < 10 and mp + 3 or mp - 9
  return string.format('%04d-%02d', yoe + era * 400 + (m <= 2 and 1 or 0), m)
end

local function load_budget(budget, leases, now)
  for _, lease in ipairs(redis.call('ZRANGEBYSCORE', leases, 1, int(now))) do
    redis.call('HINCRBY', budget, 'reserved', int(0 - string.match(lease, ':(%d+)$')))
    redis.call('ZADD', leases, 0, lease)
  end
  local v = redis.call('HMGET', budget, 'spent', 'reserved')
  return tonumber(v[1] or 0), tonumber(v[2] or 0)
end
"""

# The budget keys depend on the server's clock, so they are derived here from prefixes. They share
# the team's hash tag, hence its cluster slot.
_ACQUIRE = (
    _PRELUDE
    + """
local offset, lease = tonumber(ARGV[1]), tonumber(ARGV[2])
local rpm, tpm = tonumber(ARGV[3]), tonumber(ARGV[4])
local budget_limit, tokens, cost, id = tonumber(ARGV[5]), tonumber(ARGV[6]), ARGV[7], ARGV[8]
local now = now_ms(offset)
local period = month(now)
local budget, leases = KEYS[2] .. period, KEYS[3] .. period
local member = id .. ':' .. cost

-- The client resends a command whose reply was lost.
if redis.call('ZSCORE', leases, member) then return {'ok', now, 0} end

local b = load_bucket(KEYS[1], now, rpm, tpm)
local spent, reserved = load_budget(budget, leases, now)
local kind, wait = 'ok', 0
if spent + reserved + cost > budget_limit then
  kind = 'budget'
else
  -- The epsilon absorbs float error, so that waiting exactly `wait` is always enough.
  local req_wait = 1 - b.req > 1e-6 and math.ceil((1 - b.req) * 60000 / rpm) or 0
  local tok_wait = tokens - b.tok > 1e-6 and math.ceil((tokens - b.tok) * 60000 / tpm) or 0
  wait = math.max(req_wait, tok_wait)
  if wait > 0 then
    kind = req_wait >= tok_wait and 'requests' or 'tokens'
  else
    b.req, b.tok = b.req - 1, b.tok - tokens
    redis.call('HINCRBY', budget, 'reserved', cost)
    redis.call('ZADD', leases, int(now + lease), member)
    redis.call('EXPIRE', budget, BUDGET_TTL)
    redis.call('EXPIRE', leases, BUDGET_TTL)
  end
end
save_bucket(KEYS[1], now, b, lease)
return {kind, now, wait}
"""
)

_SETTLE = (
    _PRELUDE
    + """
local bucket, budget, leases = KEYS[1], KEYS[2], KEYS[3]
local offset, lease = tonumber(ARGV[1]), tonumber(ARGV[2])
local id, held_cost, held_tokens, cost, tokens = ARGV[3], ARGV[4], ARGV[5], ARGV[6], ARGV[7]
local member = id .. ':' .. held_cost
local expiry = redis.call('ZSCORE', leases, member)
if not expiry then return 0 end

redis.call('ZREM', leases, member)
if tonumber(expiry) > 0 then
  redis.call('HINCRBY', budget, 'reserved', int(0 - held_cost))
end
redis.call('HINCRBY', budget, 'spent', cost)
redis.call('EXPIRE', budget, BUDGET_TTL)

if redis.call('EXISTS', bucket) == 1 then
  local now = now_ms(offset)
  local b = load_bucket(bucket, now)
  b.tok = math.min(b.tpm, b.tok + held_tokens - tokens)
  save_bucket(bucket, now, b, lease)
end
return 1
"""
)

_USAGE = (
    _PRELUDE
    + """
local now = now_ms(tonumber(ARGV[1]))
local period = month(now)
local b = load_bucket(KEYS[1], now, tonumber(ARGV[2]), tonumber(ARGV[3]))
local spent, reserved = load_budget(KEYS[2] .. period, KEYS[3] .. period, now)
return {now, spent, reserved, math.floor(b.req + 1e-6), math.floor(b.tok + 1e-6)}
"""
)


def _utc(ms: int) -> datetime:
    return datetime.fromtimestamp(ms / 1000, UTC)


def _seconds_to_next_month(now: datetime) -> float:
    first = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return ((first + timedelta(days=32)).replace(day=1) - now).total_seconds()


class Limiter:
    def __init__(self, redis: Redis, lease_seconds: int = 900) -> None:
        self._redis = redis
        self._lease_ms = lease_seconds * 1000
        self._clock_offset_ms = 0  # added to the Redis clock; lets tests travel in time
        self._acquire = redis.register_script(_ACQUIRE)
        self._settle = redis.register_script(_SETTLE)
        self._usage = redis.register_script(_USAGE)

    @staticmethod
    def _keys(team: str, period: str = "") -> list[str]:
        prefix = f"gateway:{{{team}}}"
        return [f"{prefix}:bucket", f"{prefix}:budget:{period}", f"{prefix}:leases:{period}"]

    async def acquire(self, team: TeamConfig, tokens: int, cost_nano: int) -> Reservation:
        """Hold tokens and money for one request, or raise LimitExceeded and hold nothing."""
        if tokens > team.tokens_per_minute:
            raise LimitExceeded(
                "tokens",
                f"request needs {tokens} tokens, more than team {team.name!r} may use "
                f"per minute ({team.tokens_per_minute})",
            )
        reservation_id = uuid.uuid4().hex
        kind, now_ms, wait_ms = await self._acquire(
            keys=self._keys(team.name),
            args=[
                self._clock_offset_ms,
                self._lease_ms,
                team.requests_per_minute,
                team.tokens_per_minute,
                team.budget_nano,
                tokens,
                cost_nano,
                reservation_id,
            ],
        )
        kind = kind.decode() if isinstance(kind, bytes) else kind
        now = _utc(now_ms)
        if kind == "ok":
            return Reservation(reservation_id, team.name, f"{now:%Y-%m}", tokens, cost_nano)
        if kind == "budget":
            raise LimitExceeded(
                kind,
                f"team {team.name!r} has reached its monthly budget of "
                f"${team.monthly_budget_usd:,.2f}",
                _seconds_to_next_month(now),
            )
        limit = team.requests_per_minute if kind == "requests" else team.tokens_per_minute
        raise LimitExceeded(
            kind,
            f"team {team.name!r} is over its limit of {limit} {kind} per minute",
            wait_ms / 1000,
        )

    async def settle(self, res: Reservation, tokens: int, cost_nano: int) -> None:
        """Replace the hold with real usage. Only the first call for a reservation counts."""
        await self._settle(
            keys=self._keys(res.team, res.period),
            args=[
                self._clock_offset_ms,
                self._lease_ms,
                res.id,
                res.cost_nano,
                res.tokens,
                cost_nano,
                tokens,
            ],
        )

    async def usage(self, team: TeamConfig) -> dict[str, Any]:
        return (await self.usage_many([team]))[0]

    async def usage_many(self, teams: Sequence[TeamConfig]) -> list[dict[str, Any]]:
        """Usage of each team, in the order given, for one round trip in total."""
        if not teams:
            return []
        async with self._redis.pipeline(transaction=False) as pipe:
            # Loading it every time costs no round trip and survives a Redis restart.
            pipe.script_load(self._usage.script)
            for team in teams:
                pipe.evalsha(
                    self._usage.sha,
                    3,
                    *self._keys(team.name),
                    self._clock_offset_ms,
                    team.requests_per_minute,
                    team.tokens_per_minute,
                )
            _, *rows = await pipe.execute()
        return [self._describe_usage(team, *row) for team, row in zip(teams, rows, strict=True)]

    @staticmethod
    def _describe_usage(
        team: TeamConfig, now_ms: int, spent: int, reserved: int, requests: int, tokens: int
    ) -> dict[str, Any]:
        return {
            "period": f"{_utc(now_ms):%Y-%m}",
            "budget_usd": team.monthly_budget_usd,
            "spent_usd": spent / NANO_PER_USD,
            "reserved_usd": reserved / NANO_PER_USD,
            "remaining_usd": max(0, team.budget_nano - spent - reserved) / NANO_PER_USD,
            "requests_available": requests,
            "tokens_available": tokens,
        }

    async def ping(self) -> None:
        await self._redis.ping()
