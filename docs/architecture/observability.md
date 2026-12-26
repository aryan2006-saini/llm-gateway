# Observability

Code: `gateway/metrics.py`, `gateway/tracing.py`, `ops/`. Tests: `tests/test_metrics.py`, `tests/test_tracing.py`.

Each of the four outputs answers a different question.

| Output | Question | Kept |
|---|---|---|
| Metrics at `/metrics` | How is the system doing, and since when? | By Prometheus |
| Request log in the [console](admin-api.md) | What happened to this request? | About 5,000 requests, in Redis |
| Traces over OTLP | Where did the time go, across services? | By your collector |
| Process log on stderr | What went wrong inside a replica? | By your platform |

A failing metric scrape, trace export or request log write does not affect a chat request.

## Metrics

All names start with `llm_gateway_`.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `requests_total` | counter | `team`, `model`, `status` | Finished chat requests with a valid key, body and alias. `model` is the alias |
| `request_duration_seconds` | histogram | `team`, `model` | Full duration, streaming included. 4xx answers are left out, because instant refusals would hide slow requests |
| `inflight_requests` | gauge | `team` | Requests in progress |
| `rejections_total` | counter | `team`, `reason` | Refused before any provider was called: `requests`, `tokens`, `budget` or `limiter_unavailable` |
| `tokens_total` | counter | `team`, `provider`, `model`, `direction` | Tokens charged, `input` or `output`. `model` is the provider's name for it |
| `cost_usd_total` | counter | `team`, `provider`, `model` | Spend since this process started |
| `budget_spent_usd`, `budget_limit_usd` | gauge | `team` | Spend and budget of the month. Spend is read from Redis at scrape time, so every replica reports the shared total |
| `time_to_first_token_seconds` | histogram | `provider`, `model` | From the arrival of the request to the first chunk, failed attempts included. Streams only |
| `attempts_total` | counter | `provider`, `model`, `outcome` | Upstream attempts: `ok`, `error`, `timeout`, `rate_limited` or `circuit_open` |
| `attempt_duration_seconds` | histogram | `provider`, `model` | Duration of attempts, without `circuit_open`, which never reached the provider |
| `failovers_total` | counter | `from_provider`, `to_provider` | Moves to the next target, including moves past an open circuit |
| `circuit_state` | gauge | `provider` | 0 closed, 1 half-open, 2 open, on this replica |

Reading them correctly:

- **Aggregate budgets with `max`, everything else with `sum`.** Every replica reports the same budget; adding them up counts it several times.
- **A 200 is not always a success.** The HTTP status of a stream is sent before its end. The metric uses the final result: 502 if the stream broke, 499 if the client left.
- **`cost_usd_total` starts at 0 with each process.** Use it for rates. Use `budget_spent_usd` for the month.
- **Budget gauges go stale when Redis is down.** They keep their last value and the log says so.
- **The first event of a new series is invisible to `rate()`.** Attempt outcomes and failovers are therefore created at 0. Refusals, requests, tokens and cost are not, so the very first refusal of a team shows only in the total.

### Cardinality

Label values come from the config or from fixed lists, never from request content. A request for an unknown model is refused before any metric is touched, and requests with a wrong key are not counted at all. The number of series therefore grows with the config:

- `requests_total`: teams × aliases × statuses seen.
- `request_duration_seconds`: teams × aliases × 19 (16 buckets, sum, count, creation time). This is the first one to watch with hundreds of teams.
- `tokens_total` and `cost_usd_total`: teams × targets, times 2 for tokens.

Request ids, trace ids and users are deliberately not labels. Look them up in the request log or in traces.

## Traces

Tracing is off until `OTEL_EXPORTER_OTLP_ENDPOINT` is set; then spans go out in batches over OTLP/HTTP. `OTEL_SERVICE_NAME` defaults to `llm-gateway`.

Each chat request gets a server span named `chat <alias>`. It ends when the stream ends and joins the caller's trace if a `traceparent` header is sent.

| Attribute or event | Content |
|---|---|
| `gen_ai.operation.name`, `gen_ai.request.model`, `gateway.team` | `chat`, the alias, the team. Set at the start |
| `gen_ai.provider.name`, `gen_ai.response.model` | Who answered |
| `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gateway.cost_usd` | What was charged |
| `http.response.status_code` | Final status, as in the metrics. 5xx marks the span as an error |
| Event `provider.attempt` | `provider`, `model`, `outcome`, `seconds` |
| Event `provider.failover` | `from`, `to` |

A chat request is one span in one trace. FastAPI's built-in tracing is switched off in `app.py`: it would add several spans per request in a separate trace, and also trace health checks, scrapes and console polls. The gateway does not send a trace context to providers.

## Alerts

Rules are in `ops/prometheus/alerts.yml`. No Alertmanager is included, so alerts show up in Prometheus but nobody is notified until you connect one.

| Alert | Fires when | What to do |
|---|---|---|
| `GatewayDown` | A scrape target fails for 30 s | Check the process and its log. An invalid config stops it at startup with the reason |
| `AllTargetsFailing` | An alias has 5xx and no success for 1 min | Look at the attempts by provider. If all circuits are open, check provider status pages and API keys. If refusals say `limiter_unavailable`, Redis is down |
| `HighErrorRate` | Over 5% 5xx for 5 min | Same as above; in the console, filter for failed requests and compare `error_code` |
| `ProviderCircuitOpen` | A circuit was open within each of the last minutes | Users are served by the next target, possibly at another price. Check the provider; the circuit closes by itself after a successful probe |
| `TeamBudgetOver80Percent` | A team has used over 80% of its month | Talk to the team. To raise the budget, change the config and restart. It resolves on the 1st, UTC |
| `HighP95Latency` | p95 of an alias over 30 s for 5 min | Compare attempt duration by provider. Long answers and slow providers look the same here, so check output tokens too |

The thresholds are starting points. An alias used for long reasoning tasks may need more than 30 s.

## Dashboard

`ops/grafana/dashboards/llm-gateway.json` is provisioned read-only; edit the file, not the UI. The team filter applies to traffic and spend. Provider panels always show all teams, because provider metrics carry no team label. Team colours follow alphabetical order, so they can shift when the filter changes.

## What is deliberately not recorded

- **Prompts and completions.** Not in metrics, traces, the request log or the process log.
- **API keys.** Provider answers to a rejected key are replaced by a fixed text, since some quote part of the key.
- **Requests with a wrong key or an invalid body.** They have no trustworthy team. Rate-limit them in the proxy in front.
- **End users.** The gateway knows teams, not people.

One caveat: when every target fails, the process log contains the providers' error messages. A provider could quote a fragment of the request in such a message, so treat the process log as confidential.
