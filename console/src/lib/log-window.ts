import { formatClock, formatCount } from './format'
import type { RequestRow } from './types'

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

/** What a figure from the request log covers: "the last 214 requests, since 14:03:27". */
export function describeWindow(rows: readonly RequestRow[], now = Date.now()): string {
  const first = rows[0]
  if (!first) return 'no requests yet'
  const today = new Date(first.at).toDateString() === new Date(now).toDateString()
  const since = today ? formatClock(first.at) : `${day.format(first.at)}, ${formatClock(first.at)}`
  return rows.length === 1 ? `one request, at ${since}` : `the last ${formatCount(rows.length)} requests, since ${since}`
}
