# Deployment

Files: `Dockerfile`, `docker-compose.yml`, `dev/run.sh`, `ops/`.

## Topology

```mermaid
flowchart LR
    Apps[Applications] --> Proxy[TLS proxy or load balancer]
    Admin[Console users] --> Proxy
    Proxy --> G1[Gateway replica]
    Proxy --> G2[Gateway replica]
    G1 & G2 --> Redis[(Redis, persistent)]
    G1 & G2 --> LLM[Providers]
    Prom[Prometheus] -->|each replica directly| G1 & G2
    Grafana --> Prom
```

The gateway speaks plain HTTP. TLS, connection limits and throttling of bad keys belong to the proxy. The proxy must not buffer responses, or streaming stops working, and its read timeout must be longer than the longest silence of a model.

Do not expose `/metrics` or `/readyz` to the internet: they need no key and reveal team names, spend and provider state. The same goes for `/docs` and `/openapi.json`, which FastAPI serves by default. Restrict `/admin` and `/console` to your network if you can.

| Way to run | Command | For |
|---|---|---|
| Demo | `dev/run.sh` | Trying it out with mock providers. The keys are public |
| Compose | `docker compose up --build` | One machine. Publishes ports on 127.0.0.1 only |
| Your platform | The image from `Dockerfile` | Production |

The image has three stages: Node builds the console, uv installs the locked Python packages, and the final image contains only the results. It runs as an unprivileged user.

GitHub builds it on every push (`.github/workflows/tests.yml`), starts the Compose stack, sends a request with and without a provider outage, checks the console, Prometheus and Grafana, and restarts the gateway and Redis to see that the budgets are kept. The image is not published.

## Configuration

One YAML file, read once at startup from `GATEWAY_CONFIG`. A change needs a restart. Unknown keys and broken references stop the process with a message, so a typo cannot silently remove a limit.

| Variable | Purpose |
|---|---|
| `GATEWAY_CONFIG` | Path of the config. Default `config.yaml`; `/app/config.yaml` in the image |
| `REDIS_URL` | Overrides `redis_url` |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | Named by `api_key_env` in the config; you can choose other names |
| `GATEWAY_CONSOLE_DIR` | Console build, if not in `console/dist` |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SERVICE_NAME` | Turn on and name [traces](observability.md) |

## Secrets

- Provider keys are only ever read from the environment. Inject them from your secret store.
- Team and admin keys are stored as SHA-256. That is safe only for long random keys, since short ones can be guessed offline. The example config shows how to create one.
- To replace a team key, change its hash and restart all replicas. There is no overlap period with two valid keys.
- `REDIS_URL` may contain a password. Pass it as a variable, not in the YAML file.

## Redis

Redis holds the month's spend. If it is lost, every team starts again with a full budget.

| Topic | Recommendation | Trade-off |
|---|---|---|
| Persistence | `appendonly yes`, as in Compose | The default fsync runs every second, so a crash can forget about one second of spend. `appendfsync always` closes that gap and costs latency on every request |
| Eviction | `maxmemory-policy noeviction` | Any other policy may delete a budget. With `noeviction` a full Redis refuses writes and the gateway refuses requests |
| Sharing | A database of its own | `FLUSHDB` or an eviction policy meant for a cache would hit the budgets |
| Failover | A managed Redis with one stable address | Replication is asynchronous: the last writes before a failover can be missing, so teams may overspend slightly |
| Cluster, Sentinel | Not supported by the client setup | Keys are prepared for a cluster, the code uses a single endpoint |
| Location | Close to the gateway | Every request waits for one call before and one after the provider |

When Redis is down, chat requests are refused with 503. This is intended: nothing else enforces the budgets. `/readyz` then fails on all replicas at once, so a load balancer may answer with its own error page.

Memory is small: a few hundred bytes per team and month, plus roughly 3 MB for the request log.

## Scaling

Add replicas; they need no coordination. Some things are per process:

| Shared through Redis | Per process |
|---|---|
| Budgets, rate limits, holds | Circuit breakers: each replica finds an outage for itself |
| Request log | Metric counters |
| | Connections: up to 50 to Redis, 100 idle ones per provider |

**Run one worker per container.** With `uvicorn --workers 4`, each worker has its own counters and circuits, and a scrape reaches a random one. Counters then appear to jump and reset. For the same reason Prometheus must scrape every replica directly, not through the load balancer.

## Health and shutdown

- `/healthz` says the process runs. Use it for liveness.
- `/readyz` also checks Redis. Use it for readiness, never for liveness: restarting the gateway does not repair Redis.

On SIGTERM the server stops accepting connections and lets running requests finish. The image allows 50 s, then cancels them. A cancelled stream is charged at an estimate; a cancelled request without a stream is charged nothing, since its usage is unknown. After that the request log is flushed (2 s at most) and traces are sent. The server does not wait for the requests it cancels, so the gateway does: it keeps Redis and the request log open until they have settled, for 5 s at most. Give the container at least 60 s to stop. If it is killed earlier, holds stay until their 15 minute lease ends and the cost of those requests is never recorded.

## Upgrades

1. Read the diff of `config.example.yaml`.
2. Deploy the new version with the old config, then change the config. An old version refuses to start with a key it does not know, which also matters for a rollback.
3. Replace replicas one at a time. Old and new ones can share Redis, even with different limits.

A team's name is part of its Redis keys. Renaming a team gives it a fresh budget.

## Checklist

- [ ] TLS proxy in front, response buffering off
- [ ] `/metrics`, `/readyz` and `/docs` closed to the outside
- [ ] Placeholder key hashes replaced, prices checked against the providers' price pages
- [ ] A spending limit set at each provider as well, as a second line of defence
- [ ] Redis persistent, `noeviction`, password set, backup tested
- [ ] Prometheus scrapes every replica, alerts reach a person
- [ ] Stop timeout of 60 s or more
- [ ] One failover tried on purpose, for example with a wrong provider key in staging

## Not tested

- Real providers. All tests and the demo use mocks that follow the public API formats.
- Several replicas behind a real load balancer, and Redis failover. The limiter is tested with concurrent clients against one Redis.
- Docker outside CI, and on ARM.
