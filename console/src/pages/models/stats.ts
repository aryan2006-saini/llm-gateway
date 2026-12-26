import type { Outcome, RequestRow } from '@/lib/types'

export interface TargetStats {
  attempts: number
  outcomes: Record<Outcome, number>
  /** Middle duration of the attempts that were answered. Null without any. */
  medianMs: number | null
}

export function median(values: readonly number[]): number | null {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length >> 1
  const high = sorted[middle]
  if (high === undefined) return null
  return sorted.length % 2 ? high : (sorted[middle - 1]! + high) / 2
}

export const targetKey = (alias: string, provider: string, model: string) => JSON.stringify([alias, provider, model])

/** Counts every attempt in the request log per stop of a chain. One request can hold several, also at one stop. */
export function statsByTarget(rows: readonly RequestRow[]): Map<string, TargetStats> {
  const durations = new Map<string, number[]>()
  const stats = new Map<string, TargetStats>()
  for (const row of rows) {
    for (const { provider, model, outcome, ms } of row.attempts) {
      const key = targetKey(row.model, provider, model)
      let entry = stats.get(key)
      if (!entry) {
        entry = { ...NO_STATS, outcomes: { ...NO_STATS.outcomes } }
        stats.set(key, entry)
        durations.set(key, [])
      }
      entry.attempts++
      entry.outcomes[outcome]++
      if (outcome === 'ok') durations.get(key)!.push(ms)
    }
  }
  for (const [key, entry] of stats) entry.medianMs = median(durations.get(key)!)
  return stats
}

export const NO_STATS: TargetStats = {
  attempts: 0,
  outcomes: { ok: 0, error: 0, timeout: 0, rate_limited: 0, circuit_open: 0 },
  medianMs: null,
}
