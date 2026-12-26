# Architecture

One process type, one shared store. A gateway replica keeps nothing that must survive it: budgets, rate limits and the request log live in Redis, and circuit breakers are cheap to relearn.

```mermaid
flowchart TB
    subgraph clients [Clients]
        SDK[OpenAI SDK or curl]
        Console[Web console]
    end
    subgraph gateway [Gateway replica]
        API[app.py: HTTP API]
        Call[call.py: request lifecycle]
        Limits[limits.py: budgets and rate limits]
        Router[router.py: failover and circuits]
        Providers[providers.py: format adapters]
        Log[request_log.py: recent requests]
        Admin[admin.py: console API]
        Obs[metrics.py and tracing.py]
    end
    Redis[(Redis)]
    SDK --> API --> Call
    Call --> Limits --> Redis
    Call --> Router --> Providers --> Upstream[OpenAI, Anthropic, Ollama]
    Call --> Log --> Redis
    Call --> Obs --> Prom[Prometheus, Grafana, OTLP collector]
    Console --> Admin --> Redis
```

## Modules

| Module | Owns | Design |
|---|---|---|
| `app.py`, `call.py`, `core.py`, `errors.py` | HTTP API, one request from hold to settlement | [Request lifecycle](request-lifecycle.md) |
| `limits.py` | Token buckets, budgets, holds | [Limits and budgets](limits.md) |
| `router.py` | Retries, failover, circuit breakers | [Routing and failover](routing.md) |
| `providers.py` | Translation to and from each provider's format | [Provider adapters](providers.md) |
| `metrics.py`, `tracing.py`, `ops/` | Metrics, traces, alerts, Grafana | [Observability](observability.md) |
| `request_log.py`, `admin.py` | Recent requests and the API behind the console | [Request log and admin API](admin-api.md) |
| `gateway/evals/` | Test suites, scoring and runs | [Evaluation and red-team lab](evals.md) |
| `console/` | The web console | [Console](console.md) and [Design system](design-system.md) |
| `Dockerfile`, `docker-compose.yml`, `dev/` | Running it | [Deployment](deployment.md) |

## Contracts between modules

`types.py` holds every type that crosses a module boundary.

| From | To | Contract |
|---|---|---|
| `call` | `limits` | `acquire(team, tokens, cost_nano) -> Reservation`, then exactly one `settle(reservation, tokens, cost_nano)` |
| `call` | `router` | `complete` or `stream` with an ordered list of `Target`; returns `Routed` |
| `router` | `providers` | OpenAI-shaped dicts in and out; every failure is a `ProviderError` that says whether another target may be tried |
| `call` | `request_log` | `add(RequestRecord)`: never blocks, never raises, never contains a prompt or completion |
| `evals` | `call` | One `Call` per test case with exactly one `Target`, so failover cannot happen |
| `console` | `admin` | The JSON described in [Request log and admin API](admin-api.md) |

## Rules that hold everywhere

1. **A team cannot spend past its budget.** Money is held before a provider is called.
2. **Every hold is settled once,** whatever ends the request: success, error, broken stream or a client that leaves.
3. **Prompts and completions are never stored,** logged, traced or shown. The one exception is the [evaluation lab](evals.md), which keeps the answers to its own invented test cases for 30 days.
4. **Observability never breaks a request.** If metrics, traces or the request log fail, the caller does not notice.
5. **Money is integer nano-dollars** until it is displayed.
