import type { GatewayState, RequestRow } from '@/lib/types'
import { isRefused } from './minute'

/** A stay at one provider. Retries there are one hop. */
export interface Hop {
  provider: string
  /** False when the open circuit held every try, so the provider never saw the request. */
  entered: boolean
}

/** The way one request took: who asked, for what, and which providers were tried in which order. */
export interface Journey {
  key: string
  team: string
  alias: string
  hops: Hop[]
  /** `refused`: stopped by the gateway. `left`: the client went away before any provider answered or failed. */
  end: 'served' | 'failed' | 'refused' | 'left'
}

export function journeyOf(row: RequestRow): Journey {
  const hops: Hop[] = []
  for (const { provider, outcome } of row.attempts) {
    const last = hops.at(-1)
    const entered = outcome !== 'circuit_open'
    if (last?.provider === provider) last.entered ||= entered
    else hops.push({ provider, entered })
  }
  const end = isRefused(row) ? 'refused'
    : row.provider !== null && row.error_code !== 'stream_interrupted' ? 'served'
    : row.status === 499 ? 'left'
    : 'failed'
  const path = hops.map((hop) => [hop.provider, hop.entered])
  return { key: JSON.stringify([row.team, row.model, end, path]), team: row.team, alias: row.model, hops, end }
}

export interface Flow {
  journey: Journey
  count: number
}

/** Equal journeys counted together, in a stable order. */
export function flowsOf(rows: readonly RequestRow[]): Flow[] {
  const flows = new Map<string, Flow>()
  for (const row of rows) {
    const journey = journeyOf(row)
    const flow = flows.get(journey.key)
    if (flow) flow.count++
    else flows.set(journey.key, { journey, count: 1 })
  }
  return [...flows.values()].sort((a, b) => (a.journey.key < b.journey.key ? -1 : 1))
}

/** One team, model or provider: what is hovered, focused or selected. */
export type Focus = { [K in 'team' | 'model' | 'provider']?: string | null }

export const hasFocus = ({ team, model, provider }: Focus) => Boolean(team ?? model ?? provider)

export const inFocus = ({ team, alias, hops }: Journey, focus: Focus) =>
  (!focus.team || focus.team === team) &&
  (!focus.model || focus.model === alias) &&
  (!focus.provider || hops.some((hop) => hop.provider === focus.provider))

/** Everything that can carry traffic. Built from the configuration, so it keeps still while traffic changes. */
export interface Network {
  teams: { name: string; aliases: string[] }[]
  /** `chains` lists the providers in the order they are tried. More than one after a config change. */
  aliases: { name: string; chains: string[][]; learned?: Learned[] }[]
  providers: string[]
}

/**
 * A route from the log that the configured chain does not explain: a request pinned to one provider,
 * as the eval lab sends them, or one from before a config change. It belongs to the teams that used it.
 */
export interface Learned {
  chain: string[]
  teams: string[]
}

/** All ways a model's requests can take, and who can take them. */
export const routesOf = (network: Network, alias: string): Learned[] => {
  const { chains, learned = [] } = network.aliases.find((candidate) => candidate.name === alias) ?? { chains: [] }
  const teams = network.teams.filter((team) => team.aliases.includes(alias)).map((team) => team.name)
  return [...chains.map((chain) => ({ chain, teams })), ...learned]
}

const startsWith = (chain: readonly string[], names: readonly string[]) => names.every((name, index) => chain[index] === name)

export function networkOf(state: GatewayState, flows: readonly Flow[]): Network {
  const teams = new Map(state.teams.map((team) => [team.name, new Set(team.models)]))
  const chains = new Map(
    state.models.map((model) => {
      const names = model.targets.map((target) => target.provider)
      return [model.alias, [names.filter((name, index) => name !== names[index - 1])]]
    }),
  )
  const learned = new Map<string, Learned[]>()
  const providers = new Set(state.providers.map((provider) => provider.name))

  // Requests can be older than the current configuration. They still get a track.
  for (const { journey } of flows) {
    if (!teams.has(journey.team)) teams.set(journey.team, new Set())
    teams.get(journey.team)!.add(journey.alias)
    if (!chains.has(journey.alias)) chains.set(journey.alias, [])
    const names = journey.hops.map((hop) => hop.provider)
    names.forEach((name) => providers.add(name))
    const known = chains.get(journey.alias)!
    if (names.length === 0 || known.some((chain) => startsWith(chain, names))) continue
    if (known.length === 0) {
      known.push(names)
      continue
    }
    const routes = learned.get(journey.alias) ?? []
    learned.set(journey.alias, routes)
    const route = routes.find(({ chain }) => startsWith(chain, names))
    if (!route) routes.push({ chain: names, teams: [journey.team] })
    else if (!route.teams.includes(journey.team)) route.teams.push(journey.team)
  }
  const order = [...chains.keys()]
  return {
    teams: [...teams].map(([name, aliases]) => ({ name, aliases: order.filter((alias) => aliases.has(alias)) })),
    aliases: [...chains].map(([name, list]) => ({ name, chains: list, ...(learned.has(name) && { learned: learned.get(name)! }) })),
    providers: [...providers],
  }
}

/** The provider that comes first for a model now, if this journey began at another one. */
export function passedOver({ alias, hops }: Pick<Journey, 'alias' | 'hops'>, state: Pick<GatewayState, 'models'>): string | null {
  const first = state.models.find((model) => model.alias === alias)?.targets[0]?.provider
  return first && hops[0] && hops[0].provider !== first ? first : null
}

export function describeRoute(journey: Journey, state?: Pick<GatewayState, 'models'>): string {
  const { hops, end } = journey
  if (end === 'refused') return 'Refused by the gateway, no provider was called'
  if (hops.length === 0) return 'The client left before a provider answered'
  const direct = state && passedOver(journey, state) ? 'Sent straight to one provider: ' : ''
  return direct + hops
    .map(({ provider, entered }, index) => {
      if (!entered) return `${provider} skipped, circuit open`
      const last = index === hops.length - 1
      return `${provider} ${last && end === 'served' ? 'answered' : last && end === 'left' ? 'was asked when the client left' : 'failed'}`
    })
    .join(', then ')
}
