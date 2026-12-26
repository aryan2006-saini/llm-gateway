# Limits and budgets

Code: `gateway/limits.py`. Tests: `tests/test_limits.py`.

## Purpose

Decide in one atomic step whether a team may make a request, and hold the tokens and money it could use until the real numbers are known. All replicas share the state through Redis.

## Interface

```python
limiter.acquire(team, tokens, cost_nano) -> Reservation   # or LimitExceeded, holding nothing
limiter.settle(reservation, tokens, cost_nano) -> None    # only the first call counts
limiter.usage(team) -> dict
limiter.usage_many(teams) -> list[dict]                   # same order, one round trip
limiter.ping() -> None
```

`LimitExceeded.kind` is `requests`, `tokens` or `budget`, with `retry_after` in seconds. A request that needs more tokens than a full minute's allowance is refused without `retry_after`, because waiting cannot help. Redis errors are passed on; the caller decides what they mean.

## State in Redis

| Key | Type | Content |
|---|---|---|
| `gateway:{team}:bucket` | hash | `req` and `tok` left, the `rpm` and `tpm` they relate to, `ts` in ms |
| `gateway:{team}:budget:YYYY-MM` | hash | `spent` and `reserved` in nano-dollars |
| `gateway:{team}:leases:YYYY-MM` | sorted set | `id:cost`, scored by expiry in ms; 0 means expired |

The braces are a hash tag: they put a team's keys in one cluster slot, which a script needs. Budget keys live 40 days after the last write. A bucket lives until it would be full again plus one lease, since a missing bucket is read as a full one.

## Data flow

```mermaid
stateDiagram-v2
    [*] --> Refused: over a limit
    [*] --> Held: acquire
    Held --> Settled: settle
    Held --> Expired: lease runs out
    Expired --> Settled: late settle
    Settled --> [*]
```

| Step | `reserved` | `spent` | Token bucket |
|---|---|---|---|
| Acquire | + held cost | | - held tokens |
| Settle | - held cost | + real cost | + held - real |
| Expire | - held cost | | |
| Late settle | | + real cost | + held - real |

## Key algorithms

**Three Lua scripts.** `acquire`, `settle` and `usage` each run as one script. Redis runs scripts one at a time, so checking and holding cannot be interleaved with another request.

**Token bucket.** Capacity is one minute's allowance and refill is continuous. Nothing runs on a timer: each script computes the refill from the time since `ts`. If the first refusal says "wait 3.2 s", waiting that long is enough, provided no one else takes the tokens.

**Changing a limit.** The bucket stores the limits it was filled under. When the config differs, it refills at the old rate and then scales in proportion, so a full bucket stays full and an empty one stays empty. Replicas with different configs during a rollout do no damage.

**Budget check.** `spent + reserved + cost > limit` refuses. It comes before the rate check, since a team without money should not be told to retry in a second.

**Leases.** A gateway that dies cannot settle, so each hold expires after 15 minutes. There is no cleanup job: whichever script next loads the budget sweeps expired holds. An expired lease is kept with score 0 so that a late settle is still counted, once.

**Debt.** If a call used more tokens than were held, `tok` goes negative and the team waits until it has refilled.

**One clock.** Time comes from Redis, and the month is computed in Lua from that time. Clock drift between replicas does not matter. The reservation remembers its month, so a call that starts on the 31st is charged to that month.

**Reading many teams.** `usage_many` sends one pipeline: `SCRIPT LOAD`, then one `EVALSHA` per team. Loading each time costs no extra round trip and survives a Redis restart. Each team's row is consistent in itself; the rows are not one snapshot.

## Invariants

1. `spent + reserved` never passes the budget through an `acquire`.
2. A refused request holds nothing.
3. A reservation is counted in `spent` at most once, whether settled early, late or twice.
4. If the reply to `acquire` is lost and the client library resends it, the hold is not doubled.
5. Money is an integer. Floats appear only in the two bucket levels.

## Failure modes

| Failure | What happens |
|---|---|
| Redis unreachable | The call raises and `call.py` answers 503 |
| Redis restarts with an empty script cache | redis-py reloads the script on `NOSCRIPT`; `usage_many` always loads it |
| Redis loses its data | Budgets start at zero and buckets are full. Use persistence (`appendonly yes`) |
| The gateway dies with holds open | They are released after the lease |
| A request outlives its lease | Its money is available to others until it settles, so the team can end up over budget by that amount |
| Settle never arrives | The hold is released and the spend is not counted |

## Alternatives rejected

| Alternative | Why not |
|---|---|
| Fixed windows (`INCR` with expiry) | Lets through twice the limit around a window edge |
| Sliding log of requests | Memory grows with the request rate |
| `WATCH` and `MULTI` | Retries under contention, which is when the limiter matters most |
| Local counters synced now and then | Every replica could spend the remaining budget in the meantime |
| A Redlock around the check | More round trips for what one script already gives |
| A SQL database for money | Durable, but a second store and slower on the hot path. Worth revisiting if budgets become invoices |

## Tests

`tests/test_limits.py` runs the real scripts on a real `redis-server`. Time moves by an offset added to the Redis clock, so no test sleeps. It covers concurrent requests against each limit, two gateways on one budget, exact retry times, expiry and late settlement, month rollover, changed limits, amounts too large for a double-formatted number, and key expiry.

## Known limits

- One team's requests go through one Redis slot, so a single team cannot scale beyond one Redis core.
- Budgets are per calendar month in UTC.
- A large backlog of expired leases is swept in one script run, which blocks Redis for that moment.
- `usage` also sweeps, so it writes and cannot run on a read replica.
- Lua numbers are doubles, so exact arithmetic ends at 2^53 nano-dollars, about nine million dollars per team and month.
