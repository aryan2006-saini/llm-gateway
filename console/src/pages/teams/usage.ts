import type { SignalText } from '@/lib/signals'
import type { RequestRow, Team, TeamUsage } from '@/lib/types'

/** From here on a limit counts as nearly used. */
const NEAR = 0.8
/** The first tenth of a month says too little about the rest of it. */
const MIN_ELAPSED = 0.1

const shareOf = (used: number, limit: number) => (limit > 0 ? Math.max(0, used / limit) : 1)

/** How much of each limit is taken, from 0 to 1. Held money counts: it cannot be spent twice. */
export function usedShares({ limits }: Team, usage: TeamUsage) {
  return {
    budget: shareOf(usage.spent_usd + usage.reserved_usd, limits.monthly_budget_usd),
    requests: shareOf(limits.requests_per_minute - usage.requests_available, limits.requests_per_minute),
    tokens: shareOf(limits.tokens_per_minute - usage.tokens_available, limits.tokens_per_minute),
  }
}

/** The signal for one share of a per-minute limit. It refills by itself, so it is never a stop. */
export const rateState = (share: number) => (share >= NEAR ? 'caution' : undefined)

export function budgetState(team: Team, usage: TeamUsage) {
  if (usage.remaining_usd <= 0) return 'stop'
  return usedShares(team, usage).budget >= NEAR ? 'caution' : undefined
}

/** Where a team stands, named after the limit that matters most. */
export function teamSignal(team: Team): SignalText {
  if (!team.usage) return { state: 'off', label: 'Usage unknown' }
  const budget = budgetState(team, team.usage)
  if (budget === 'stop') return { state: 'stop', label: 'Budget used up' }
  if (budget) return { state: 'caution', label: 'Budget nearly used' }
  const { requests, tokens } = usedShares(team, team.usage)
  if (requests >= tokens && rateState(requests)) return { state: 'caution', label: 'Near request limit' }
  if (rateState(tokens)) return { state: 'caution', label: 'Near token limit' }
  return { state: 'clear', label: 'Within limits' }
}

const RANK = { stop: 0, caution: 1, clear: 2, off: 3 }

/**
 * Teams at or near a limit first, then by budget used. Per-minute limits only decide the group:
 * they move with every request, and ranking by them would shuffle the table all the time.
 */
export function byCloseness(teams: readonly Team[]): Team[] {
  const budget = (team: Team) => (team.usage ? usedShares(team, team.usage).budget : 0)
  return teams.toSorted(
    (a, b) => RANK[teamSignal(a).state] - RANK[teamSignal(b).state] || budget(b) - budget(a),
  )
}

export interface Projection {
  /** Spend at the end of the month if the average pace so far holds. */
  usd: number
  /** When that pace reaches the budget, if it does so this month. */
  runsOutAt: number | null
}

/** Null when an honest figure is not possible: early in the month, nothing spent, or another month. */
export function projectMonthEnd(team: Team, now: number): Projection | null {
  const { usage, limits } = team
  if (!usage || usage.spent_usd <= 0) return null
  // The gateway counts months in UTC.
  const [year = NaN, month = NaN] = usage.period.split('-').map(Number)
  const start = Date.UTC(year, month - 1)
  const elapsed = (now - start) / (Date.UTC(year, month) - start)
  if (!(elapsed >= MIN_ELAPSED && elapsed < 1)) return null
  const usd = usage.spent_usd / elapsed
  const left = limits.monthly_budget_usd - usage.spent_usd
  const runsOut = left > 0 && usd > limits.monthly_budget_usd
  return { usd, runsOutAt: runsOut ? now + (left / usage.spent_usd) * (now - start) : null }
}

const REFUSALS = new Set(['budget_exceeded', 'rate_limit_exceeded', 'request_too_large', 'limiter_unavailable'])

export interface Refusals {
  code: string
  count: number
  lastAt: number
}

/** Requests the gateway refused because of a limit, by team, the most frequent reason first. */
export function refusalsByTeam(rows: readonly RequestRow[]): Map<string, Refusals[]> {
  const teams = new Map<string, Refusals[]>()
  for (const { team, error_code: code, at } of rows) {
    if (code === null || !REFUSALS.has(code)) continue
    const list = teams.get(team) ?? []
    teams.set(team, list)
    const known = list.find((entry) => entry.code === code)
    if (known) {
      known.count++
      known.lastAt = Math.max(known.lastAt, at)
    } else list.push({ code, count: 1, lastAt: at })
  }
  for (const list of teams.values()) list.sort((a, b) => b.count - a.count)
  return teams
}
