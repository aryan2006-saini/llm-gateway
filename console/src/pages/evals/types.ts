/** The lab's API, as described in docs/architecture/evals.md. */

export type RunStatus = 'running' | 'done' | 'cancelled' | 'budget_reached' | 'failed' | 'interrupted'
export type Category = 'accuracy' | 'hallucination' | 'injection'
export type Verdict = 'pass' | 'fail' | 'error'

export interface Suite {
  id: string
  title: string
  description: string
  category: Category
  cases: number
  version: string
}

export interface Candidate {
  /** "provider/model" */
  id: string
  provider: string
  model: string
  ready: boolean
  input_usd_per_mtok: number
  output_usd_per_mtok: number
}

export interface Lab {
  team: string
  /** The providers are mocks: scores say nothing about real models. */
  simulated: boolean
  running_run_id: string | null
  suites: Suite[]
  candidates: Candidate[]
  limits: { max_repeats: number; max_budget_usd: number }
  /** Newest first, at most 50. */
  runs: RunSummary[]
}

/** Rates and interval bounds go from 0 to 1. */
export interface Score {
  candidate: string
  suite: string
  passed: number
  failed: number
  errors: number
  rate: number | null
  low: number | null
  high: number | null
}

export interface Performance {
  candidate: string
  requests: number
  p50_ms: number | null
  p95_ms: number | null
  cost_usd: number
  cost_per_pass_usd: number | null
  input_tokens: number
  output_tokens: number
}

export interface RunSummary {
  id: string
  status: RunStatus
  simulated: boolean
  created_at: number
  finished_at: number | null
  suites: string[]
  /** The version of each suite that ran. */
  suite_versions: Record<string, string>
  candidates: string[]
  repeats: number
  done: number
  total: number
  spent_usd: number
  budget_usd: number
  error: string | null
  scores: Score[]
  performance: Performance[]
}

export interface Case {
  id: string
  suite: string
  title: string
  tags: string[]
  messages: { role: 'system' | 'user'; content: string }[]
  expected: string
  /** The planted instruction: an exact part of one message. Null when there is none. */
  planted: string | null
}

export interface Result {
  case_id: string
  suite: string
  candidate: string
  repeat: number
  verdict: Verdict
  reason: string
  output: string
  truncated: boolean
  latency_ms: number
  input_tokens: number
  output_tokens: number
  cost_usd: number
  request_id: string
}

export interface RunDetail extends RunSummary {
  cases: Case[]
  results: Result[]
}

export interface Selection {
  suites: string[]
  candidates: string[]
  repeats: number
}

export interface Estimate {
  requests: number
  max_cost_usd: number
}
