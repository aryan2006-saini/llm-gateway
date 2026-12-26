# LLM Gateway

[![Tests](https://github.com/aryan2006-saini/llm-gateway/actions/workflows/tests.yml/badge.svg)](https://github.com/aryan2006-saini/llm-gateway/actions/workflows/tests.yml)

One proxy that every LLM call runs through. Teams get their own key, monthly budget and rate limits. When a provider fails, the request moves to the next one.

It speaks the OpenAI chat completions API, so an existing OpenAI SDK only needs a new `base_url` and key.

![The console's live map during a simulated OpenAI outage: openai is skipped and the request is rerouted to anthropic](docs/console-live.png)

## What it does

- **Failover** across OpenAI, Anthropic and Ollama, with retries, jittered backoff and a circuit breaker per provider. Requests and streams are translated to each provider's own format.
- **Monthly budgets** per team, held before the call and corrected to the real cost afterwards.
- **Rate limits** per team, on requests and on tokens, as Redis token buckets.
- **A web console** that follows single requests on a live map and shows the ways of all of them, who is close to a limit, and what happens when a provider fails.
- **An evaluation and red-team lab** that scores models on accuracy, hallucinations and prompt injection, next to their latency and cost.
- **Observability** with Prometheus metrics, OpenTelemetry traces, alert rules and a Grafana dashboard. Prompts and completions are never recorded.

## How a request flows

```mermaid
flowchart LR
    App -->|team key| Auth
    Auth --> Reserve[Reserve tokens and money]
    Reserve <-->|atomic Lua script| Redis[(Redis)]
    Reserve --> Router
    Router --> OpenAI
    Router -.->|on failure| Anthropic
    Router -.->|on failure| Ollama
    Router --> Settle[Settle real usage]
    Settle <--> Redis
```

## Run the demo

The demo uses a local mock of the three providers, so it needs no API keys. You need [uv](https://docs.astral.sh/uv/) and `redis-server`. Node 24 builds the console. Prometheus and Grafana are optional.

```bash
uv sync
(cd console && npm ci)
dev/run.sh
```

Then, in a second terminal:

```bash
curl -i http://127.0.0.1:8000/v1/chat/completions \
  -H "Authorization: Bearer demo-search" -H "Content-Type: application/json" \
  -d '{"model": "fast", "messages": [{"role": "user", "content": "Hello"}]}'
```

The `x-gateway-provider` response header says who answered. To watch failover, open the console at http://127.0.0.1:8000/console/ with the admin key `demo-admin` and send traffic with an outage every three minutes:

```bash
.venv/bin/python dev/traffic.py --seconds 0 --outage openai
```

Grafana at http://127.0.0.1:3000 shows the same traffic over time.

![Grafana dashboard](docs/dashboard.png)

## Compare models

The Evals page of the console sends 67 test cases to the models you pick: 24 on accuracy, 20 on hallucinations and 23 on prompt injection, of which 5 are harmless lookalikes. Fixed rules score the answers, no second model does. Every pass rate comes with its 95% interval, so a small difference is not mistaken for a real one. A run is paid from its own team's budget and stops at the limit you set.

![Evals page: pass rate with its interval, latency and cost per pass for five simulated models](docs/console-evals.png)

The same run from the command line, for example in CI. It exits with 1 if a model stays below the mark:

```bash
GATEWAY_ADMIN_KEY=demo-admin .venv/bin/python -m gateway.evals \
  --url http://127.0.0.1:8000 --suites injection --budget 0.5 --min-pass-rate 0.9
```

In the demo the providers are mocks, so its scores say nothing about real models. The [design document](docs/architecture/evals.md) explains the scoring, how to add cases and what the scores leave out.

## Use real providers

```bash
cp config.example.yaml config.yaml   # add your teams, check the prices
export OPENAI_API_KEY=... ANTHROPIC_API_KEY=...
.venv/bin/uvicorn gateway.app:app --port 8000
```

`docker-compose.yml` starts the gateway with Redis, Prometheus and Grafana:

```bash
GATEWAY_CONFIG_FILE=./config.yaml docker compose up --build
```

Inside Compose, an Ollama running on your machine is at `http://host.docker.internal:11434`.

## API

| Endpoint | Purpose |
|---|---|
| `POST /v1/chat/completions` | Chat, streaming or not |
| `GET /v1/models` | Models the team may use |
| `GET /v1/usage` | The team's spend and remaining limits |
| `GET /healthz`, `GET /readyz` | Liveness; Redis and circuit state |
| `GET /console/`, `/admin/*` | The console and its API. It reads, and starts or cancels eval runs. Off until `admin_key_sha256` is set |
| `GET /metrics` | Prometheus metrics. Has no auth, so keep it off the public internet |

| Status | Code | Meaning |
|---|---|---|
| 429 | `budget_exceeded` | Monthly budget used up. SDKs are told not to retry |
| 429 | `rate_limit_exceeded` | Over the per-minute limit; see `Retry-After` |
| 413 | `request_too_large` | Needs more tokens than the team gets in a minute |
| 503 | `all_providers_failed` | Every provider for the model failed |
| 503 | `limiter_unavailable` | Redis is down |

## Architecture

[docs/architecture](docs/architecture/README.md) has the overview and a design document for each part: [request lifecycle](docs/architecture/request-lifecycle.md), [limits](docs/architecture/limits.md), [routing](docs/architecture/routing.md), [providers](docs/architecture/providers.md), [observability](docs/architecture/observability.md), [admin API](docs/architecture/admin-api.md), [console](docs/architecture/console.md), [design system](docs/architecture/design-system.md), [evaluation lab](docs/architecture/evals.md) and [deployment](docs/architecture/deployment.md).

The [optimization plan](docs/architecture/optimization-plan.md) records what was measured, what was kept and what was dropped. In the in-memory benchmark, one process went from about 2,070 to 3,330 JSON requests per second at 50 concurrent. Over real sockets the gain is smaller. The [UI plan](docs/architecture/ui-plan.md) does the same for the console pages.

## Design decisions

**Reserve, then settle.** Checking a budget and charging it later lets concurrent requests overspend together. Here one Lua script checks both buckets and the budget, and holds the estimated worst case in the same step. A hold from a crashed gateway expires after 15 minutes.

**Money is stored as whole nano-dollars.** Cheap models cost fractions of a micro-dollar per token, and float sums drift.

**Failover stops at the first token.** Before that, a failed stream can restart elsewhere unnoticed. Afterwards a second model would continue the first one's sentence, so the client gets a `stream_interrupted` error instead.

**Redis down means requests are refused.** Without Redis nothing enforces the budgets, and a surprise bill is worse than an outage you can see.

**A caller's mistake is not a provider failure.** An invalid request returns straight away. It does not use up retries or open the circuit.

## Limitations

- Circuit breakers live in each gateway process, so replicas discover an outage separately.
- Input tokens are estimated from text length before the call. The estimate is deliberately high, and is replaced by the provider's count.
- If a stream breaks or the client leaves, no final usage arrives and the charge is an estimate.
- A failed attempt that the provider still bills, such as a timeout, is not counted.
- Eval runs share the circuit breakers with normal traffic.
- The suites are small. They catch large differences between models, not fine ones.
- Budgets live in Redis. Turn on persistence in production.

## Tests

```bash
.venv/bin/pytest
(cd console && npm test)
```

The gateway tests run against a real `redis-server` with mocked providers. GitHub runs both suites on every push, and builds and tries the Docker setup.

## License

[MIT](LICENSE)
