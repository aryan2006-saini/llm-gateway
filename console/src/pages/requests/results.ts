import { requestSignal } from '@/lib/signals'
import type { RequestRow } from '@/lib/types'

/** Values of ?result=. The labels are those of `requestSignal`, which decides. */
export const RESULTS = [
  { value: 'answered', label: 'Answered' },
  { value: 'failed-over', label: 'Failed over' },
  { value: 'refused', label: 'Refused' },
  { value: 'failed', label: 'Failed' },
  { value: 'client-left', label: 'Client left' },
]

export interface RowFilter {
  team: string | null
  model: string | null
  provider: string | null
  result: string | null
}

/** A request belongs to every provider that was tried for it, not only to the one that answered. */
export function matches(row: RequestRow, { team, model, provider, result }: RowFilter): boolean {
  return (
    (!team || row.team === team) &&
    (!model || row.model === model) &&
    (!provider || row.provider === provider || row.attempts.some((attempt) => attempt.provider === provider)) &&
    (!result || requestSignal(row).label === RESULTS.find((option) => option.value === result)?.label)
  )
}
