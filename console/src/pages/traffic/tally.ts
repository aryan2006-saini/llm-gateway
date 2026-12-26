import type { Flow } from '@/lib/journeys'

export interface TeamTally {
  requests: number
  refused: number
}

/** Requests, not tries: two failed tries of one request at a provider count once. */
export interface ProviderTally {
  answered: number
  failed: number
  /** Held by the open circuit. */
  skipped: number
}

const at = <T,>(map: Map<string, T>, key: string, empty: () => T): T => {
  const known = map.get(key)
  if (known) return known
  const value = empty()
  map.set(key, value)
  return value
}

/** The figures beside the names in the diagram. */
export function tallyOf(flows: readonly Flow[]) {
  const teams = new Map<string, TeamTally>()
  const models = new Map<string, number>()
  const providers = new Map<string, ProviderTally>()
  for (const { journey, count } of flows) {
    const team = at(teams, journey.team, () => ({ requests: 0, refused: 0 }))
    team.requests += count
    if (journey.end === 'refused') team.refused += count
    models.set(journey.alias, (models.get(journey.alias) ?? 0) + count)
    journey.hops.forEach(({ provider, entered }, index) => {
      const tally = at(providers, provider, () => ({ answered: 0, failed: 0, skipped: 0 }))
      const last = index === journey.hops.length - 1
      if (!entered) tally.skipped += count
      else if (last && journey.end === 'served') tally.answered += count
      else if (!last || journey.end === 'failed') tally.failed += count
    })
  }
  return { teams, models, providers }
}
