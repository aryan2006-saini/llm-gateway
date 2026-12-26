# Request log and admin API

Modules: `gateway/request_log.py`, `gateway/admin.py`. Consumer: the [web console](console.md).

The console needs two things the public API does not offer: a view across all teams, and a list of recent requests. Both are read-only. Nothing here can change a budget, a limit or the config.

```mermaid
flowchart LR
    Call[call.py] -->|"add(), in memory"| Queue[Bounded queue]
    Queue -->|"background task, batches"| Stream[("Redis stream<br/>gateway:requests")]
    Stream -->|XRANGE| Admin[admin.py]
    Limits[limits.py] -->|usage of all teams| Admin
    Router[router.py] -->|circuits of this replica| Admin
    Admin --> Console[Browser]
```

## Request log

`add(record)` is called once for every chat request with a valid key, body and model alias, including refused and failed ones. It serialises the record, puts it in a queue and returns. A background task writes the queue to Redis.

| Decision | Value | Why |
|---|---|---|
| Storage | One Redis stream, about 5,000 entries | All replicas share it, Redis assigns ordered ids, and trimming is part of the write |
| Trimming | `MAXLEN ~ 5000` | Approximate trimming is much cheaper; the stream may hold slightly more |
| Queue | 2,000 records, oldest dropped first | Memory stays bounded while Redis is away, and new records are worth more |
| Batching | Up to 50 records per pipeline, at most 0.25 s after the first | One round trip instead of one per request |
| Retry | Pause doubles from 0.5 s to 30 s | One log line when writing starts to fail, one when it works again |
| Shutdown | Final flush, at most 2 s | A stuck Redis must not hold up a deployment |

Consequences:

- A record appears in the log about a quarter of a second after its request ends.
- Delivery is best effort. A crash loses what is still queued. If Redis applied a write but its reply was lost, the batch is written twice; the records then share an `id`.
- The log is for looking at recent traffic. It is not an audit trail or a billing source: spend comes from the budget counters in `limits.py`.
- Drops are counted in `RequestLog.dropped` and logged at most once a minute.

### Record

`RequestRecord` in `types.py`, as JSON. It never contains prompts or completions.

| Field | Meaning |
|---|---|
| `id`, `trace_id` | `x-request-id` of the response; the OpenTelemetry trace, null when tracing is off |
| `at` | Start, Unix milliseconds |
| `team`, `model`, `stream` | Who asked, for which alias, streamed or not |
| `status`, `error_code` | HTTP status and gateway error code. 499: the client left. 502 with `stream_interrupted`: the stream broke after its 200 was sent |
| `provider`, `upstream_model` | Who answered; null if nobody did |
| `input_tokens`, `output_tokens`, `cost_usd` | What was charged |
| `usage_estimated` | True when the provider reported no usage and the charge is an estimate |
| `latency_ms`, `first_token_ms` | Full duration; time to first token, streams only |
| `attempts` | Every try: `provider`, `model`, `outcome`, `ms` |

### Reading

`read(after, limit)` returns records oldest first, and a cursor. The cursor is a stream id.

- Without `after`: the latest `limit` records.
- With `after`: the first `limit` records after it. Fewer than `limit` means the reader has caught up.
- A cursor older than the retained log continues from the oldest record kept. The reader is not told about the gap.

## Admin API

### Authentication

The config key `admin_key_sha256` holds the SHA-256 of one admin key, in the same form as team keys. It must differ from every team key. The hash of an empty string is rejected, because that is what `shasum` prints when the shell variable was not set.

- No `admin_key_sha256`: `/admin/*` and `/console/*` answer 404. The feature is off by default.
- Otherwise `Authorization: Bearer <admin key>` is required, and hashes are compared in constant time. Team keys do not work here, and the admin key does not work for `/v1`.

There is one key and no user accounts. Whoever has it sees the spend of every team. There is no throttling of wrong keys either, so use a long random key and keep the port behind TLS.

All errors use the OpenAI error format. Data and authentication errors carry `Cache-Control: no-store`.

### `GET /admin/state`

```json
{
  "generated_at": 1798300000000,
  "providers": [{"name": "openai", "type": "openai", "circuit": "closed", "ready": true}],
  "models": [{"alias": "fast", "targets": [{
    "provider": "openai", "model": "gpt-6-luna",
    "input_usd_per_mtok": 0.1, "output_usd_per_mtok": 0.5,
    "long_prompt": {"above_tokens": 272000, "input_usd_per_mtok": 0.2, "output_usd_per_mtok": 0.75}
  }]}],
  "teams": [{
    "name": "search", "models": ["fast"],
    "limits": {"requests_per_minute": 600, "tokens_per_minute": 400000, "monthly_budget_usd": 5},
    "usage": {"period": "2026-12", "spent_usd": 0.1, "reserved_usd": 0, "remaining_usd": 4.9,
              "requests_available": 598, "tokens_available": 399000}
  }],
  "limiter_available": true
}
```

- `circuit` is `closed`, `half_open` or `open`, **as seen by the replica that answered**. Behind a load balancer two polls can disagree. For all replicas use the `llm_gateway_circuit_state` metric.
- An `open` circuit stays `open` after its cooldown until the next request probes it.
- `ready` is false when the provider names an `api_key_env` that is unset or empty. It does not check that the key works.
- Team `models` lists real aliases; `"*"` is resolved.
- When Redis is down or takes more than 2 s, the answer is still 200, with `usage: null` for every team and `limiter_available: false`. Chat requests are being refused at that moment, so the console has to be able to show it.

### `GET /admin/requests?after=&limit=200`

```json
{"requests": [{"cursor_id": "1798300000000-0", "id": "req_...", "team": "search"}], "cursor": "1798300000000-0"}
```

Each item is a full record plus `cursor_id`, its own position. Pass `cursor` as the next `after`. `limit` is 1 to 1000.

| Status | Code | When |
|---|---|---|
| 400 | `invalid_cursor` | `after` is not a stream id |
| 400 | `invalid_request` | `limit` out of range |
| 401 | `invalid_api_key` | Missing or wrong admin key |
| 404 | `not_found` | Admin API is off |
| 503 | `request_log_unavailable` | Redis is down or too slow |

## Serving the console

The gateway serves the built console itself, so the browser talks to one origin and no CORS is needed. Files come from `console/dist` in the project root, or from `GATEWAY_CONSOLE_DIR`. The build must use the base path `/console/`.

| Request | Answer |
|---|---|
| `/console` | Redirect to `/console/` |
| `/console/assets/*` | The file, cached for a year: Vite puts a content hash in the name |
| Another existing file | The file, revalidated on every use |
| A path without an extension | `index.html`, revalidated on every use, so client-side routes survive a reload |
| A missing file with an extension, or under `assets/` | 404 |
| No build present | 404 with the build command |

The files are public to anyone who can reach the port, and contain no data. The data needs the key.

Every console response has `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a Content Security Policy: everything from this origin only, no `data:` URLs, no framing. Inline styles are allowed because Radix UI adds `<style>` elements at runtime; inline scripts are not. Paths that leave the build directory, including through symlinks, are answered with 404.
