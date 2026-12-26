# Routing and failover

Code: `gateway/router.py`. Tests: `tests/test_router.py`.

## Purpose

Given an ordered list of targets, get an answer from the first one that can give it: retry what is worth retrying, move on when it is not, and leave a failing provider alone for a while.

## Interface

```python
Router(providers, config, observer, clock)
await router.complete(targets, body, on_attempt) -> Routed   # .response is set
await router.stream(targets, body, on_attempt) -> Routed     # .chunks is set; aclose() it if unread
router.states() -> {"openai": "closed", ...}
```

`Routed` names the target that served and lists the errors before it. Two exceptions come out:

- `ProviderError` with `retryable=False`: the request is at fault, and no other target was tried.
- `AllTargetsFailed`: carries every error, in order.

There are two ways to watch. The `observer` belongs to the process and feeds metrics with attempts, failovers and circuit changes. `on_attempt` belongs to one call and receives an `Attempt` (provider, model, outcome, milliseconds).

## Data flow

```mermaid
flowchart TB
    T[Next target] --> P{Circuit gives a permit?}
    P -- no --> N[Record circuit_open]
    P -- yes --> C[Call provider]
    C -- success --> Done[Return Routed]
    C -- ProviderError --> Q{Retryable at all?}
    Q -- no --> E[Raise to caller]
    Q -- yes --> S{Worth repeating here, retries left?}
    S -- yes --> B[Back off] --> P
    S -- no --> N2[Fail over]
    N --> N2
    N2 -- targets left --> T
    N2 -- none left --> F[Raise AllTargetsFailed]
```

## What each error leads to

| Status | Same target again | Next target | Counts against the circuit |
|---|---|---|---|
| None (connection failed) | yes | yes | yes |
| 5xx, including 504 for a timeout and 502 for an unusable body | yes | yes | yes |
| 408 | yes | yes | yes |
| 409 | yes | yes | no |
| 429 | no | yes | yes |
| 401, 403, 404 and other 4xx | no | yes | no |
| 400, 413, 422 from the provider | no | no | no |
| 400 raised by an adapter for an unsupported feature | no | yes | no |

A wrong key or a missing model does not open the circuit. It is a configuration error that a cooldown cannot fix, and other models at that provider may still work.

Attempt outcomes are `ok`, `error`, `timeout` (408 and 504), `rate_limited` (429) and `circuit_open`.

**Backoff** before retry *n* is `backoff_seconds * 2^(n-1)`, multiplied by a random factor between 0.5 and 1 so that callers do not return in step.

## Circuit breaker

One per provider, in each process.

```mermaid
stateDiagram-v2
    [*] --> closed
    closed --> open: breaker_failures failures in a row
    open --> half_open: first request after the cooldown
    half_open --> closed: probe succeeds
    half_open --> open: probe fails
```

`acquire()` returns a `Permit` or `None`. The permit takes one verdict: `success`, `failure`, or `release` when the call says nothing about health (it was cancelled, or failed through the caller's fault). In `half_open` only one permit exists at a time.

Every state change increments an epoch, and a verdict from an older epoch is ignored. Without this, a slow request that started before an outage could close a circuit that has just opened.

## Streams

Failover is possible until the first chunk arrives, so `stream` waits for that chunk before it returns. After that the client has seen output, and an error is raised to the caller.

A streaming attempt ends when the stream does. Its outcome, duration and verdict are reported then, and its duration covers the whole stream. A probe is the exception: the first chunk is enough to close the circuit, otherwise one long answer would block every other request to that provider.

`_Stream` is a class and not an async generator. Closing a generator that was never iterated skips its `finally` blocks, which would leak the upstream connection and the permit.

## Invariants

1. Targets are tried in the configured order.
2. A permit gets one verdict, also on cancellation. A probe slot can never leak.
3. Once a chunk has been returned, no other target is tried.
4. Every attempt that ends in success or a provider error is reported once to the observer and once to `on_attempt`. A skipped target is reported as `circuit_open`.
5. The upstream iterator is closed when the reader stops early or is cancelled.

## Failure modes

| Failure | What happens |
|---|---|
| Provider down | Retries, then failover. After `breaker_failures` in a row it is skipped without a call |
| Provider hangs | The adapter's timeout turns it into a 504, then as above |
| All circuits open | `AllTargetsFailed` at once, with no upstream call |
| Upstream sends an empty stream | Treated as a 502, so it fails over |
| Caller cancelled while a target is being called | The permit is released and nothing is recorded, since the attempt has no outcome |

## Alternatives rejected

| Alternative | Why not |
|---|---|
| Circuit state in Redis | A Redis round trip per attempt to save each replica a few failed calls. Relearning is cheap |
| Error-rate window | Needs a minimum volume and more settings. Consecutive failures react at low traffic too |
| Hedged requests (ask two providers, take the faster) | Pays twice for tokens |
| Choosing by latency or price | The operator's order is predictable and easy to explain in an incident |
| Continuing a broken stream at another provider | The second model would not continue the first one's text |

## Tests

`tests/test_router.py` uses scripted fake providers and a manual clock, so nothing sleeps. It covers retry and failover per status, backoff growth, every circuit transition, late verdicts, cancelled probes, and closing streams read not at all, partly and while blocked.

## Known limits

- There is no deadline for the whole request. With 60 second timeouts, one retry and three targets the worst case is six minutes.
- The breaker is per provider, not per model. One overloaded model can open the circuit for the others.
- Consecutive counting never opens for a provider that fails every second request.
- Retry decisions ignore the provider's `retry-after`. It is passed on to the client when every target fails.
