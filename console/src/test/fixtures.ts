import type { Attempt, GatewayState, RequestRow, Target, Team } from '@/lib/types'

/** Fixed clock for tests: 26 December 2026, 12:00 UTC. */
export const NOW = Date.UTC(2026, 11, 26, 12, 0, 0)

export const ADMIN_KEY = 'demo-admin'

const target = (provider: string, model: string, input: number, output: number): Target => ({
  provider,
  model,
  input_usd_per_mtok: input,
  output_usd_per_mtok: output,
  long_prompt: null,
})

const team = (
  name: string,
  models: string[],
  [requests, tokens, budget]: [number, number, number],
  [spent, reserved, requestsLeft, tokensLeft]: [number, number, number, number],
): Team => ({
  name,
  models,
  limits: { requests_per_minute: requests, tokens_per_minute: tokens, monthly_budget_usd: budget },
  usage: {
    period: '2026-12',
    spent_usd: spent,
    reserved_usd: reserved,
    remaining_usd: Math.max(0, budget - spent - reserved),
    requests_available: requestsLeft,
    tokens_available: tokensLeft,
  },
})

/** OpenAI is out, Ollama is being tried again, support has spent its budget. */
export const state: GatewayState = {
  generated_at: NOW,
  limiter_available: true,
  providers: [
    { name: 'openai', type: 'openai', circuit: 'open', ready: false },
    { name: 'anthropic', type: 'anthropic', circuit: 'closed', ready: true },
    { name: 'ollama', type: 'ollama', circuit: 'half_open', ready: true },
  ],
  models: [
    {
      alias: 'fast',
      targets: [
        target('openai', 'mock-mini', 0.15, 0.6),
        target('anthropic', 'mock-swift', 1, 5),
        target('ollama', 'mock-local', 0.05, 0.05),
      ],
    },
    {
      alias: 'smart',
      targets: [
        {
          ...target('anthropic', 'mock-deep', 3, 15),
          long_prompt: { above_tokens: 200_000, input_usd_per_mtok: 6, output_usd_per_mtok: 22.5 },
        },
        target('openai', 'mock-pro', 2.5, 10),
      ],
    },
  ],
  teams: [
    team('search', ['fast', 'smart'], [600, 400_000, 5], [1.284, 0.0123, 571, 362_400]),
    team('support', ['fast', 'smart'], [300, 200_000, 0.05], [0.0499, 0, 300, 200_000]),
    team('research', ['fast', 'smart'], [10, 100_000, 5], [0.4031, 0.0041, 0, 71_250]),
    team('billing', ['fast'], [60, 50_000, 20], [16.92, 0.0008, 58, 48_100]),
  ],
}

const ok = (provider: string, model: string, ms: number): Attempt => ({ provider, model, outcome: 'ok', ms })

/** An ordinary answered request. Override what a case needs. */
export const request = (n: number, override: Partial<RequestRow> = {}): RequestRow => ({
  cursor_id: `${NOW - 60_000 + n * 1000}-0`,
  id: `req_${n.toString(16).padStart(8, '0')}`,
  at: NOW - 60_000 + n * 1000,
  team: 'search',
  model: 'fast',
  stream: false,
  status: 200,
  error_code: null,
  provider: 'openai',
  upstream_model: 'mock-mini',
  input_tokens: 412,
  output_tokens: 128,
  cost_usd: 0.0001386,
  usage_estimated: false,
  latency_ms: 640,
  first_token_ms: null,
  attempts: [ok('openai', 'mock-mini', 638)],
  trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
  ...override,
})

const refused: Partial<RequestRow> = {
  status: 429,
  provider: null,
  upstream_model: null,
  input_tokens: 0,
  output_tokens: 0,
  cost_usd: 0,
  latency_ms: 1.4,
  attempts: [],
}

/** One example of everything that can happen to a request. */
export const cases = {
  answered: request(1),
  streamed: request(2, {
    team: 'research',
    model: 'smart',
    stream: true,
    provider: 'anthropic',
    upstream_model: 'mock-deep',
    input_tokens: 1840,
    output_tokens: 702,
    cost_usd: 0.01605,
    latency_ms: 4120,
    first_token_ms: 380,
    attempts: [ok('anthropic', 'mock-deep', 4118)],
  }),
  failedOver: request(3, {
    provider: 'anthropic',
    upstream_model: 'mock-swift',
    cost_usd: 0.001052,
    latency_ms: 1490,
    attempts: [
      { provider: 'openai', model: 'mock-mini', outcome: 'error', ms: 212 },
      { provider: 'openai', model: 'mock-mini', outcome: 'error', ms: 198 },
      ok('anthropic', 'mock-swift', 910),
    ],
  }),
  skippedOpenCircuit: request(4, {
    team: 'billing',
    provider: 'anthropic',
    upstream_model: 'mock-swift',
    cost_usd: 0.001052,
    latency_ms: 870,
    attempts: [
      { provider: 'openai', model: 'mock-mini', outcome: 'circuit_open', ms: 0 },
      ok('anthropic', 'mock-swift', 868),
    ],
  }),
  overBudget: request(5, { ...refused, team: 'support', error_code: 'budget_exceeded' }),
  rateLimited: request(6, { ...refused, team: 'research', error_code: 'rate_limit_exceeded' }),
  brokenStream: request(7, {
    stream: true,
    status: 502,
    error_code: 'stream_interrupted',
    provider: 'ollama',
    upstream_model: 'mock-local',
    output_tokens: 41,
    cost_usd: 0.0000227,
    usage_estimated: true,
    latency_ms: 2210,
    first_token_ms: 540,
    attempts: [
      { provider: 'openai', model: 'mock-mini', outcome: 'circuit_open', ms: 0 },
      { provider: 'anthropic', model: 'mock-swift', outcome: 'rate_limited', ms: 95 },
      { provider: 'ollama', model: 'mock-local', outcome: 'error', ms: 2110 },
    ],
  }),
  allFailed: request(8, {
    status: 503,
    error_code: 'all_providers_failed',
    provider: null,
    upstream_model: null,
    output_tokens: 0,
    cost_usd: 0,
    latency_ms: 6340,
    attempts: [
      { provider: 'openai', model: 'mock-mini', outcome: 'circuit_open', ms: 0 },
      { provider: 'anthropic', model: 'mock-swift', outcome: 'rate_limited', ms: 95 },
      { provider: 'ollama', model: 'mock-local', outcome: 'timeout', ms: 5000 },
    ],
  }),
  clientLeft: request(9, {
    stream: true,
    status: 499,
    output_tokens: 63,
    usage_estimated: true,
    latency_ms: 1130,
    first_token_ms: 310,
    attempts: [ok('openai', 'mock-mini', 1128)],
  }),
} satisfies Record<string, RequestRow>

/** Oldest first, like the API. */
export const requests: RequestRow[] = Object.values(cases)
