# Optimization plan

What the gateway itself costs per request, and what was done about it. Measured with `dev/bench.py`: one process, the real app called directly, providers in memory, real Redis, Apple A18 Pro laptop.

```
.venv/bin/python dev/bench.py --redis redis://127.0.0.1:6380/9 --repeats 5
```

The database must be empty; the script refuses otherwise and flushes only that one.

## Plan

| Step | Idea | Must not change |
|---|---|---|
| 1 | Parse and write stream chunks with orjson; do no work twice per chunk | Chunk contents, usage accounting, in-band errors |
| 2 | Avoid framework work the hot path does not need | OpenAI error format, validation, auth |
| 3 | Make tracing free when no collector is configured | The `chat` span when one is |
| 4 | Read team usage in one round trip for `/metrics` and the console | Values |
| 5 | uvloop and httptools in the server | |

A step is kept only if the benchmark shows a gain.

## Results

Old and new code took turns in one session, seven runs each. Throughput and latencies are medians over the runs. Both sides used uvloop and the same request log.

| Case | Before | After | Change | p50 before, after | p99 before, after |
|---|---|---|---|---|---|
| JSON, one at a time | 1,453/s | 2,179/s | +50% | 0.63, 0.40 ms | 1.85, 1.44 ms |
| JSON, 50 concurrent | 2,069/s | 3,325/s | +60% | 22.61, 14.02 ms | 44.80, 41.87 ms |
| JSON, 200 KB prompt | 835/s | 1,598/s | +91% | 1.10, 0.53 ms | 3.40, 2.51 ms |
| Stream, 300 events in one read | 405/s | 961/s | +137% | 2.35, 0.92 ms | 5.62, 3.51 ms |
| Same, 20 concurrent | 442/s | 1,088/s | +146% | 44.28, 15.91 ms | 68.76, 38.72 ms |
| Stream, 300 separate reads | 144/s | 183/s | +27% | 6.63, 5.19 ms | 11.85, 14.30 ms |
| Same, 20 concurrent | 311/s | 587/s | +88% | 61.75, 32.28 ms | 87.38, 57.19 ms |
| Hold and settle (control, code unchanged) | 5,695/s | 5,785/s | +1% | 0.13, 0.13 ms | 0.66, 0.62 ms |
| `/metrics`, 20 teams | 370/s | 966/s | +160% | 2.63, 0.93 ms | 5.98, 2.48 ms |

Two rows need care. The p99 of a single stream with separate reads got worse in this session; in two earlier ones it improved (8.09 to 6.73 ms, 8.00 to 6.91 ms), so p99 is not settled either way. For `/metrics` the old code reached 487 to 511/s in earlier sessions, so about +90% is the safer figure.

Through a real uvicorn on a local socket the gains are smaller, because the server's own work is included (medians of five runs, uvloop and httptools on both sides, the session with the smaller gain):

| Case | Before | After |
|---|---|---|
| JSON, 50 concurrent | 1,874/s | 2,729/s |
| Stream, 300 events in one read, 20 concurrent | 252/s | 544/s |
| Stream, 300 separate reads, 20 concurrent | 180/s | 256/s |

### Kept

Each step was measured against the one before it. Numbers from different rows come from different sessions.

| Step | Change | Effect |
|---|---|---|
| 2 | Auth dependencies are `async`. FastAPI runs plain functions in a thread pool, and that hop cost more than the lookup | JSON +28% single, +13% at 50 concurrent |
| 3 | No tracer provider without a collector. Before, the SDK built spans that went nowhere, and FastAPI traced every request because a provider existed | JSON +22% single, +33% at 50 concurrent |
| 3 | FastAPI's own tracing off, also with a collector | With a collector: JSON +18% or more, and one span per chat instead of four |
| 1 | orjson for stream chunks, in and out | Streams at 20 concurrent: about twice as fast. That session was noisy |
| 1 | One error guard per stream instead of one per event, and lines handed on per network read | Streams at 20 concurrent: +28% in one read, +12% with separate reads |
| 1 | Token estimate without a generator per chunk, and without encoding ASCII text | Streams at 20 concurrent +4% to +5%, close to the noise. Kept because it is no more complex |
| 1 | orjson for the body sent upstream and for the JSON reply | 200 KB prompt +47%, small prompts unchanged |
| 4 | `Limiter.usage_many`, one pipeline for all teams | `/metrics` with 20 teams +71% |
| 5 | uvloop with httptools; uvicorn picks both up when installed | Over a socket against asyncio with h11: JSON +1% and +21%, streams +13% to +32%. uvloop with h11 was no better than asyncio |

### Dropped

| Idea | Measured | Why |
|---|---|---|
| A plain ASGI response instead of `StreamingResponse` | +5% to +6% in one read, -5% with separate reads at 20 concurrent | Within the noise, and more code of our own |
| Joining chunks that are already waiting into one send | Over a socket: 2.1 times faster when 300 events arrive in one read, 7% to 8% slower when they arrive one by one | Providers normally send tokens as they are made |
| orjson for the response to the client | +1% to +2% | Within the noise |
| Reading the body without FastAPI's validation | JSON +5% to +9%, 200 KB prompt +16% | Validation, error order and the OpenAPI schema would have to be rebuilt by hand |
| Keeping deltas and estimating tokens at the end | Not built | Would hold the text of every open stream in memory to save a very small cost per chunk |

### Behaviour that did change

- Without a collector there is no trace, so `trace_id` in the request log is empty unless the caller sent a `traceparent`.
- With a collector, FastAPI's HTTP spans are gone. The `chat` span is unchanged, except that streams now also record their final attempt on it.
- Stream events are written without spaces after `:` and `,`. The JSON is equivalent.
- A request with text that is not valid Unicode, or an integer beyond 64 bits, is refused with 400. The first used to be reported as a provider failure; the second used to be passed on.

## What the benchmark does not show

- **Latency users notice.** A provider takes hundreds of milliseconds or more. These steps save well under one per request, or a few per stream. The gain is capacity per process, not faster answers.
- **Network cost.** Provider connections, TLS and compression are not measured.
- **Other providers.** Every case uses the OpenAI adapter. The Anthropic and Ollama paths got the same treatment but no numbers.
- **More than one replica,** or Redis on another machine, where each request pays two network round trips.
- **Quiet conditions.** This was a laptop in use. Differences under about 5% mean nothing here.
- **The request log catching up.** After a burst it writes 200 records at a time, and each write occupies the event loop for about 4 ms. The benchmark pauses between cases so that this does not land in the next one. Under sustained load it shows up in p99.
