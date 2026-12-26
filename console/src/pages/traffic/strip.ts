import { toPath } from './geometry'
import type { Flow, Journey, Network } from '@/lib/journeys'
import { type ProviderTally, tallyOf } from './tally'

const TEAM_ROW = 40
const STOP_ROW = 84

/** The way of a team whose requests go straight to a later stop. It runs beside the stops it leaves out. */
export interface Bypass {
  team: string
  stop: number
  x: number
  d: string
}

export interface Strip {
  /** Width of the platforms, and where the names beside them can start. */
  width: number
  labelX: number
  height: number
  gap: number
  /** Where the lanes end. */
  end: number
  lanes: { team: string; x: number; y: number }[]
  /** A platform reaches out to the bypasses that end at it. */
  stops: { provider: string; y: number; width: number }[]
  bypasses: Bypass[]
  /** Index of the last stop a journey got to along its lane. -1: it stayed at the gateway or took a bypass. */
  reach: (journey: Journey) => number
  bypassOf: (journey: Journey) => Bypass | undefined
  way: (journey: Journey) => string | null
  tally: (flows: readonly Flow[], stop: number) => ProviderTally | undefined
}

/** One model from top to bottom: its teams, then its providers in the order they are tried. */
export function layoutStrip(network: Network, alias: string): Strip {
  const teams = network.teams.filter((team) => team.aliases.includes(alias)).map((team) => team.name)
  const { chains = [], learned = [] } = network.aliases.find((candidate) => candidate.name === alias) ?? {}
  const along = [...new Set(chains.flat())]
  const providers = [...new Set([...along, ...learned.flatMap(({ chain }) => chain)])]
  const gap = teams.length > 6 ? 7 : 10
  const width = 24 + Math.max(0, teams.length - 1) * gap
  const lanes = teams.map((team, i) => ({ team, x: 12 + i * gap, y: 14 + i * TEAM_ROW }))

  const direct = learned.flatMap(({ chain, teams: users }) =>
    users.map((team) => ({ team, stop: providers.indexOf(chain.at(-1)!) })),
  )
  // Below the last team's name, lines change over to the bypass at 45 degrees.
  const turn = teams.length * TEAM_ROW - 6
  const bypassX = (index: number) => width + 7 + index * gap
  const laneX = (team: string) => lanes.find((lane) => lane.team === team)!.x
  const drop = Math.max(0, ...direct.map(({ team }, index) => bypassX(index) - laneX(team)))
  const first = Math.max(teams.length * TEAM_ROW + 34, turn + drop + 20)
  const stopY = (index: number) => first + index * STOP_ROW
  const bypasses = direct.map(({ team, stop }, index): Bypass => {
    const lane = lanes.find((candidate) => candidate.team === team)!
    const x = bypassX(index)
    return { team, stop, x, d: toPath([[lane.x, lane.y], [lane.x, turn], [x, turn + x - lane.x], [x, stopY(stop)]]) }
  })
  const stops = providers.map((provider, i) => ({
    provider, y: stopY(i), width: Math.max(width, ...bypasses.filter(({ stop }) => stop === i).map(({ x }) => x + 12)),
  }))

  const bypassOf = ({ team, hops }: Journey) => {
    const names = hops.map((hop) => hop.provider)
    if (names.length === 0 || chains.some((chain) => names.every((name, index) => chain[index] === name))) return undefined
    const stop = providers.indexOf(names.at(-1)!)
    return bypasses.find((bypass) => bypass.team === team && bypass.stop === stop)
  }
  const reach = (journey: Journey) =>
    bypassOf(journey) ? -1 : Math.max(-1, ...journey.hops.map((hop) => providers.indexOf(hop.provider)))
  return {
    width,
    labelX: Math.max(width, ...stops.map((stop) => stop.width)),
    height: (stops.at(-1)?.y ?? first) + 56,
    gap, lanes, stops, bypasses, reach, bypassOf,
    end: stopY(Math.max(0, along.length - 1)),
    way: (journey) => {
      if (journey.alias !== alias) return null
      const bypass = bypassOf(journey)
      if (bypass) return bypass.d
      const lane = lanes.find((candidate) => candidate.team === journey.team)
      const stop = stops[reach(journey)]
      return lane && stop ? `M${lane.x} ${lane.y}V${stop.y}` : null
    },
    tally: (flows, stop) => tallyOf(flows).providers.get(providers[stop]!),
  }
}
