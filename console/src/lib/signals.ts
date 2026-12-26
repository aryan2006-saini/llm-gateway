import type { Circuit, Outcome, RequestRow } from './types'

export type SignalState = 'clear' | 'caution' | 'stop' | 'off'

export interface SignalText {
  state: SignalState
  label: string
}

/** The one place that decides which lamp a gateway state gets. */
export const CIRCUIT_SIGNAL: Record<Circuit, SignalText & { meaning: string }> = {
  closed: { state: 'clear', label: 'Closed', meaning: 'Requests go through.' },
  half_open: {
    state: 'caution',
    label: 'Half open',
    meaning: 'One trial request decides whether traffic returns.',
  },
  open: {
    state: 'stop',
    label: 'Open',
    meaning: 'Requests skip this provider until the cooldown ends.',
  },
}

export const OUTCOME_SIGNAL: Record<Outcome, SignalText> = {
  ok: { state: 'clear', label: 'Answered' },
  error: { state: 'stop', label: 'Failed' },
  timeout: { state: 'stop', label: 'Timed out' },
  rate_limited: { state: 'caution', label: 'Rate limited' },
  circuit_open: { state: 'off', label: 'Skipped, circuit open' },
}

/** A finished request: answered, answered after failover, refused by us, or failed. */
export function requestSignal(row: Pick<RequestRow, 'status' | 'attempts' | 'error_code'>): SignalText {
  if (row.status === 499) return { state: 'off', label: 'Client left' }
  if (row.status >= 500 || row.error_code === 'stream_interrupted') return { state: 'stop', label: 'Failed' }
  if (row.status >= 400) return { state: 'caution', label: 'Refused' }
  if (hasFailedOver(row)) return { state: 'caution', label: 'Failed over' }
  return { state: 'clear', label: 'Answered' }
}

/** True when a provider other than the first one tried gave the answer. */
export function hasFailedOver({ attempts }: Pick<RequestRow, 'attempts'>): boolean {
  const last = attempts.at(-1)
  const first = attempts[0]
  return (
    last?.outcome === 'ok' &&
    (first?.provider !== last.provider || first.model !== last.model)
  )
}
