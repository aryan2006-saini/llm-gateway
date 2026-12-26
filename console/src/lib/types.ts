/** The admin API, as described in docs/architecture/admin-api.md. */

export type Circuit = 'closed' | 'half_open' | 'open'
export type Outcome = 'ok' | 'error' | 'timeout' | 'rate_limited' | 'circuit_open'

export interface Provider {
  name: string
  type: string
  circuit: Circuit
  ready: boolean
}

export interface Target {
  provider: string
  model: string
  input_usd_per_mtok: number
  output_usd_per_mtok: number
  long_prompt: null | {
    above_tokens: number
    input_usd_per_mtok: number
    output_usd_per_mtok: number
  }
}

export interface Model {
  alias: string
  /** In the order they are tried. */
  targets: Target[]
}

export interface TeamUsage {
  period: string
  spent_usd: number
  reserved_usd: number
  remaining_usd: number
  requests_available: number
  tokens_available: number
}

export interface Team {
  name: string
  models: string[]
  limits: {
    requests_per_minute: number
    tokens_per_minute: number
    monthly_budget_usd: number
  }
  /** Null when Redis cannot be read. */
  usage: TeamUsage | null
}

export interface GatewayState {
  generated_at: number
  providers: Provider[]
  models: Model[]
  teams: Team[]
  limiter_available: boolean
}

export interface Attempt {
  provider: string
  model: string
  outcome: Outcome
  ms: number
}

export interface RequestRow {
  cursor_id: string
  id: string
  /** Start, Unix ms. */
  at: number
  team: string
  model: string
  stream: boolean
  status: number
  error_code: string | null
  provider: string | null
  upstream_model: string | null
  input_tokens: number
  output_tokens: number
  cost_usd: number
  usage_estimated: boolean
  latency_ms: number
  first_token_ms: number | null
  attempts: Attempt[]
  trace_id: string | null
}

export interface RequestPage {
  /** Oldest first. */
  requests: RequestRow[]
  cursor: string
}
