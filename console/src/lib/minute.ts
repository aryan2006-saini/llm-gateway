import { PAGE_SIZE } from '@/lib/api'
import { hasFailedOver } from '@/lib/signals'
import type { RequestRow } from '@/lib/types'

export const WINDOW_MS = 60_000

export interface Minute {
  /** Requests that finished inside the window, oldest first. */
  rows: RequestRow[]
  /** Shorter than WINDOW_MS when the console does not hold a whole minute of requests. */
  coversMs: number
}

const finishedAt = (row: RequestRow) => row.at + row.latency_ms

/** What finished in the last 60 seconds. `now` is the gateway's clock, because `at` is too. */
export function lastMinute(feed: readonly RequestRow[], now: number): Minute {
  const start = now - WINDOW_MS
  const rows = feed.filter((row) => finishedAt(row) > start)
  // The log is ordered by finish, so a feed that is cut off and starts inside the window misses the rest.
  const cut = feed.length >= PAGE_SIZE && rows.length === feed.length
  const first = feed[0]
  return { rows, coversMs: cut && first ? Math.max(1000, now - finishedAt(first)) : WINDOW_MS }
}

export interface Figures {
  requests: number
  failed: number
  failedOver: number
  refused: number
  answered: number
  /** Null when nothing was answered. */
  p95Ms: number | null
  spentUsd: number
}

/** Refused by the gateway itself, before any provider was tried. */
export const isRefused = (row: Pick<RequestRow, 'status' | 'attempts'>) =>
  row.attempts.length === 0 && row.status >= 400 && row.status !== 499

export function figuresOf(rows: readonly RequestRow[]): Figures {
  const answered = rows.filter((row) => row.status < 400).map((row) => row.latency_ms).sort((a, b) => a - b)
  const refused = rows.filter(isRefused).length
  return {
    requests: rows.length,
    // Everything a provider was asked for and did not deliver. Clients that left are not failures.
    failed: rows.filter((row) => row.status >= 400 && row.status !== 499 && !isRefused(row)).length,
    failedOver: rows.filter(hasFailedOver).length,
    refused,
    answered: answered.length,
    p95Ms: answered[Math.ceil(answered.length * 0.95) - 1] ?? null, // Nearest rank: a latency that occurred.
    spentUsd: rows.reduce((sum, row) => sum + row.cost_usd, 0),
  }
}
