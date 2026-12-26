# Request lifecycle

Code: `gateway/app.py` (HTTP), `gateway/call.py` (one request), `gateway/core.py` (process wiring), `gateway/errors.py` (error format).
Tests: `tests/test_app.py`.

## Purpose

Take one OpenAI-format chat request from the socket to the provider and back, and guarantee that whatever was held for it is settled once, however it ends.

## Interface

| Endpoint | Auth | Answer |
|---|---|---|
| `POST /v1/chat/completions` | Team key | An OpenAI completion, or an event stream when `stream` is true |
| `GET /v1/models` | Team key | The aliases this team may use |
| `GET /v1/usage` | Team key | The team's budget and what is left of its rate limits |
| `GET /healthz` | None | The process is up |
| `GET /readyz` | None | 200 with circuit states, or 503 when Redis cannot be reached |
| `GET /metrics` | None | Prometheus text |

The team key is a bearer token. Only its SHA-256 is in the config, and the lookup is a dictionary access on the digest.

`ChatRequest` checks the fields the gateway acts on: `model`, `messages`, `stream`, `stream_options`, the two token limits, and `n`, which must be 1. Everything else passes to the provider adapter unread.

A successful answer carries `x-request-id`, `x-gateway-provider`, `x-gateway-model` and `x-gateway-failed-providers`. A refused or failed chat request carries `x-request-id` too, unless it is turned away before the lifecycle starts (bad key, unknown model, invalid body).

## Data flow

```mermaid
sequenceDiagram
    participant C as Client
    participant A as app.chat
    participant K as Call
    participant L as Limiter
    participant R as Router
    C->>A: POST /v1/chat/completions
    A->>A: check key, body and model access
    A->>K: new Call (id, input estimate, span)
    K->>L: acquire(estimate + max_tokens, highest target price)
    L-->>K: Reservation
    K->>R: complete or stream(targets, body, on_attempt)
    R-->>K: Routed
    alt JSON
        K-->>C: response body
        K->>L: settle(actual usage)
    else stream
        loop every chunk
            R-->>K: chunk
            K-->>C: data: chunk
        end
        K-->>C: data: [DONE]
        K->>L: settle(actual usage or estimate)
    end
    K->>K: request log, metrics, end span
```

For JSON, settlement happens before the response is sent. For a stream it happens after the last byte or after the client has gone.

## Key decisions in the code

**The hold.** `estimate_tokens` walks `messages`, `tools` and `response_format` and counts one token per three UTF-8 bytes, plus 1,600 per image. Real text averages closer to four bytes per token, so this is usually high. The output side is the request's token limit, or `default_max_tokens` if it sets none. That limit is always sent upstream, because otherwise nothing would bound the cost. The money held is the highest cost over all targets, so a failover never needs a second hold.

**Who owns cleanup.** `chat` runs `close()` in a `finally` block until it returns a `MeteredStream`. From then on the response owns it and runs it in its own `finally`. `Call.finish()` also guards itself with a flag. Both places shield the cleanup from cancellation, since a disconnect cancels the task that would otherwise settle.

**Shutdown.** `Gateway.calls` holds every call that has not settled. When its graceful timeout expires, uvicorn cancels the remaining requests and does not wait for them. `Gateway.aclose()` therefore waits until the set is empty, 5 seconds at most, and then closes the providers, the request log and Redis in that order.

**What a stream costs.** The provider's reported usage is used when there is any. A stream that broke or was abandoned has none, so the caller pays for the input estimate plus an estimate of what was streamed, capped at the token limit. The log marks such a record `usage_estimated`.

**Attempts.** `Call` hands the router a callback that receives each `Attempt` as it ends. The list belongs to the `Call`, so concurrent requests cannot mix. The same callback puts the attempt on the request's own span. It does not rely on the "current" span, which is no longer set once a stream is being sent.

## Statuses

| Status | Code | When |
|---|---|---|
| 400 | `invalid_request` | The body fails validation |
| 400, 413, 422 | `provider_rejected_request` | A provider says the request itself is wrong |
| 400 | `unsupported_request` | Every target refused it as unsupported |
| 401 | `invalid_api_key` | Missing or unknown key |
| 404 | `model_not_found` | Unknown alias, or not allowed for this team |
| 413 | `request_too_large` | Needs more tokens than the team may use in a whole minute |
| 429 | `rate_limit_exceeded` | With `retry-after` |
| 429 | `budget_exceeded` | With `x-should-retry: false`, which OpenAI SDKs obey |
| 499 | none | Logged only: the client left during a stream |
| 503 | `limiter_unavailable` | Redis is down |
| 503 | `all_providers_failed` | With `retry-after` when a provider gave one |

## Invariants

1. No provider is called without a reservation.
2. Every reservation gets one `settle`, and `finish()` has an effect once per request.
3. The upstream stream is closed before settlement, so nothing more is generated on an account that has been closed.
4. `[DONE]` is sent only after a complete stream.
5. The final attempt is in `attempts` before the record is written.

## Failure modes

| Failure | What happens |
|---|---|
| Redis down at `acquire` | 503. The gateway fails closed, because nothing else would enforce the budget |
| Redis down at `settle` | The answer still goes out and the error is logged. The hold expires after its lease and that spend is lost from the count |
| All targets fail | 503, and the whole hold is returned |
| The stream breaks after output | HTTP 200 is already sent, so an error event is written in-band and `[DONE]` is withheld |
| The client leaves during a stream | The upstream is closed and the call is settled from the estimate |
| The client leaves before the first body byte | Same: `MeteredStream` cleans up even if the generator never ran |
| Shutdown cancels a running request | It settles before Redis is closed. A stream is charged at an estimate, a JSON request nothing |
| The process is killed | The hold expires after its lease (15 minutes) |

## Alternatives rejected

| Alternative | Why not |
|---|---|
| Charge after the call, with no hold | Concurrent requests would all pass the check and overspend together |
| An exact tokenizer | One per provider and model, slow on large prompts, and still only a guess for tools and images. The estimate is corrected at settlement |
| Settle in a FastAPI background task | Background tasks do not run when the client disconnects |
| Fail open when Redis is down | Turns a Redis outage into unlimited spend |
| Collect attempts on `Routed` | A request that fails has no `Routed`, so the list would also have to travel on two exception types |

## Tests

`tests/test_app.py` runs the real app against a real Redis with mocked provider HTTP. It covers the charge for success, total failure, broken stream and early disconnect, the error codes above, the attempts in the log record, and settlement during shutdown. The disconnect and shutdown tests drive ASGI directly, because an HTTP test client cannot leave halfway.

## Known limits

- The hold is an estimate. If a provider counts more input tokens than one per three bytes, a request can settle above its hold and push a team slightly past its budget.
- A failed attempt costs the team nothing, although a provider may bill for one that timed out.
- A client that leaves before the first token is noticed only when that token arrives. A non-streaming request runs to its end and is charged.
- `/metrics` and `/readyz` have no authentication. Keep them off the public network.
