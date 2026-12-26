# Provider adapters

Code: `gateway/providers.py`. Tests: `tests/test_providers.py`.

## Purpose

Hide the differences between OpenAI, Anthropic and Ollama. The rest of the gateway only sees OpenAI-shaped dicts and `ProviderError`.

## Interface

```python
class Provider(Protocol):
    name: str
    async def complete(model, body) -> dict          # always includes usage
    def stream(model, body) -> AsyncIterator[dict]   # last chunk has choices: [] and usage
    async def aclose() -> None
```

`build_providers(config, transport)` makes one adapter per configured provider. Each has its own `httpx.AsyncClient`, so connections are pooled per provider. Several entries can share a type, for example two OpenAI-compatible servers.

`HttpProvider` holds what is common: headers, the two ways of reading a response, and error mapping. An adapter adds `_payload` plus a translation for whole responses and one for streams.

## Data flow of a stream

```mermaid
sequenceDiagram
    participant R as Router
    participant P as Adapter
    participant U as Upstream
    R->>P: stream(model, body)
    P->>P: translate the request
    P->>U: POST, streaming
    alt error status
        U-->>P: 4xx or 5xx
        P-->>R: raise ProviderError
    else 200
        loop network reads
            U-->>P: bytes
            P->>P: split on newline, keep the unfinished tail
            P-->>R: one chunk per event with output
        end
        P-->>R: last chunk: choices [] and usage
    end
```

Lines are split on `\n` in bytes. httpx's `aiter_lines()` also splits on U+2028, which is legal inside a JSON string and would cut an event in two. Inside the adapter the lines travel in one list per network read, which saves a generator step per event.

## Translation

| OpenAI field | OpenAI | Anthropic | Ollama |
|---|---|---|---|
| `max_tokens` | `max_completion_tokens` | `max_tokens`, 4096 if absent | `options.num_predict` |
| System and developer messages | as is | joined into `system` | `system` role |
| Tool results | as is | `tool_result` blocks; parallel results share a user turn | linked by tool name |
| Forced `tool_choice` | as is | `any` or `tool`; an instruction for models that reject those | unsupported |
| `response_format` JSON schema | as is | `output_config.format` | `format` |
| `response_format` JSON object | as is | an instruction in `system` | `format: json` |
| `reasoning_effort` | as is | `output_config.effort` | only `none`, as `think: false` |
| Remote image URL | as is | as is | unsupported |
| `temperature`, `top_p`, `seed`, penalties | as is, minus sampling settings for `gpt-6*` while reasoning is on | dropped | `options` |

Two kinds of mismatch are treated differently. A setting that only tunes the output may be dropped. A feature that changes what the caller gets back raises "not supported" with `retryable=True`, so a target that has it can still serve the request.

**Usage.** The OpenAI adapter always asks for `include_usage`. Anthropic reports cached input separately, so the adapter adds it to the prompt tokens. Ollama's counts are renamed.

**First chunk.** `Chunks` sends the assistant role together with the first real output. An upstream that opens a stream and then fails has produced nothing yet, so the router can still fail over.

## Errors

| What happened | Status on `ProviderError` | Retryable |
|---|---|---|
| The gateway cannot translate the request, or it holds invalid Unicode or an integer beyond 64 bits | 400 | no |
| Feature not supported by this provider | 400 | yes |
| API key missing or not printable ASCII | 401 | yes |
| Upstream answers 400, 413 or 422 | same | no |
| Upstream answers any other error | same | yes |
| Timeout | 504 | yes |
| Connection failed | none | yes |
| Unexpected JSON, missing usage, stream ended early | 502 | yes |
| Anthropic error event inside a stream | mapped from its type | not consulted once output has gone out |

## Invariants

1. Every failure while talking to an upstream is a `ProviderError`. `_reading_request` and `_reading_response` translate the parsing errors.
2. A successful result always has usage. Without it the call could not be charged, so it counts as a failure.
3. A stream either ends with its usage chunk or raises. A dropped connection never looks like a short answer.
4. API keys do not appear in messages: 401 and 403 texts are replaced, the key is redacted from other details, and only the type of an httpx exception is reported because its text can quote headers.
5. Closing a stream closes the HTTP response. `aclosing` wraps every inner generator.

## Alternatives rejected

| Alternative | Why not |
|---|---|
| The vendors' SDKs | Three dependencies with their own retries and timeouts, which would run inside the router's |
| A neutral internal format | Clients and most upstreams already speak OpenAI's; a third format doubles the translations |
| Typed models for every payload | New provider fields would be rejected or lost. Dicts pass unknown fields through |
| Passing upstream bytes straight to the client | Usage must be read and errors found, so each event is parsed anyway |

## Tests

`tests/test_providers.py` puts an `httpx.MockTransport` under each real adapter. Checks shared by all three cover statuses, timeouts, malformed JSON and key redaction. One test cuts a stream at every byte to prove that the network's packet sizes do not matter. The rest compare exact translated payloads and chunk sequences per provider. No test calls a real provider.

## Known limits

- `n` above 1, audio and the Responses API are not supported.
- For Anthropic, dropped sampling parameters are not reported to the caller.
- The read timeout is per network read, so a stream that trickles can last indefinitely.
- Model-specific rules (`gpt-6*`, `NO_FORCED_TOOLS`) are written in code and need care when models change.
