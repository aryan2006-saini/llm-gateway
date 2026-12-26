import type { Attempt, RequestRow } from '@/lib/types'

export interface Step {
  attempt: Attempt
  startMs: number
  /** The same provider and model as the step before. */
  repeated: boolean
}

/**
 * The tries on one scale. The log records how long each took but not when it began, so they are
 * placed end to end. What is left of the latency is reported instead of being drawn somewhere.
 */
export function timelineOf(row: Pick<RequestRow, 'attempts' | 'latency_ms'>) {
  let at = 0
  const steps = row.attempts.map((attempt, index): Step => {
    const startMs = at
    if (attempt.outcome !== 'circuit_open') at += attempt.ms
    const before = row.attempts[index - 1]
    return { attempt, startMs, repeated: before?.provider === attempt.provider && before.model === attempt.model }
  })
  return { steps, elsewhereMs: Math.max(0, row.latency_ms - at), totalMs: Math.max(row.latency_ms, at, 1) }
}
