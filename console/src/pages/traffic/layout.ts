import { RUN, type Point, changeRows, orderChannels, toPath, withRunIn } from './geometry'
import { type Focus, type Journey, type Network, routesOf } from '@/lib/journeys'

/** Below this width the diagram becomes one vertical strip per model. */
export const MIN_WIDTH = 600

const PAD_TOP = 34
const PAD_BOTTOM = 14
export const MIN_HEIGHT = 360
const TEAM_PITCH = 50
/** Free space above a model's lanes for its name. */
const ALIAS_GAP = 40
const PROVIDER_PITCH = 68
const CUT = 13
/** 45 degree cuts of parallel lines keep their distance when the outer cut grows by this much. */
const PARALLEL = 2 - Math.SQRT2
/** After the last crossover: a straight piece, the signal, another straight piece, the platform. */
const APPROACH = 22
const BERTH = 36
/** Where refused requests leave their team's line. */
const SIDING_FROM = 40

/** The strand that stands for all teams together where there is no room for one line per team. */
export const ALL = '*'

export interface Quiet {
  key: string
  d: string
  teams: string[]
  aliases: string[]
  providers: string[]
}

interface Stop {
  name: string
  y: number
  /** First and last lane. */
  top: number
  bottom: number
}

export interface TrackLayout {
  /** `trunk`: after the model, all teams share one line. */
  mode: 'lines' | 'trunk'
  width: number
  height: number
  /** Width of the column with the team names, and x of the end of a siding. */
  teamWidth: number
  sidingX: number
  teams: Stop[]
  aliasX: number
  aliasLabelWidth: number
  aliases: Stop[]
  signalX: number
  platformX: number
  providers: Stop[]
  /** Distance between parallel lanes, before and after the models. */
  spacing: { teams: number; providers: number }
  /** Every configured route, drawn as unlit track. */
  quiet: Quiet[]
  /** Piecewise way of a journey. */
  trace: (journey: Journey) => Piece[]
}

/** Part of a journey that other journeys can share. Lane pieces overlap, so they carry their extent. */
export interface Piece {
  /** Equal keys are the same track, except for lanes, where `from` and `to` say which part. */
  key: string
  /** The team whose line this is, or ALL. */
  strand: string
  points: Point[]
  /** Leaves or joins a lane, so its ends are drawn as bends and not as corners. */
  bends?: boolean
  deadEnd?: boolean
  lane?: { y: number; from: number; to: number }
  /** A dead end that is not part of the way on: up to the signal of a provider that did not answer. */
  stub?: boolean
}

interface Crossing {
  key: string
  hop: number
  from: string
  to: string
  aliases: string[]
  teams: Set<string>
}

const middle = (count: number, index: number, from: number, to: number) => from + ((index + 0.5) * (to - from)) / count
const lanes = (center: number, count: number, index: number, gap: number) => center + (index - (count - 1) / 2) * gap
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const nudges = [0, ...Array.from({ length: 24 }, (_, i) => (i % 2 ? -1 : 1) * Math.ceil((i + 1) / 2))]

/**
 * Lays the network out from left to right: teams, models, providers. Pure and independent of traffic.
 * One line per team all the way if that fits into `width`, else a shared trunk after the models.
 */
export function layoutTrack(network: Network, width: number, minHeight = MIN_HEIGHT): TrackLayout {
  const lines = tryLayout(network, width, 'lines', minHeight)
  return lines.spare >= 0 ? lines.layout : tryLayout(network, width, 'trunk', minHeight).layout
}

/** False when even the trunk needs more width: the diagram is then drawn as a strip, like on phones. */
export const fits = (network: Network, width: number) =>
  width >= MIN_WIDTH && (tryLayout(network, width, 'lines').spare >= 0 || tryLayout(network, width, 'trunk').spare >= 0)

function tryLayout(network: Network, width: number, mode: TrackLayout['mode'], minHeight = MIN_HEIGHT): { layout: TrackLayout; spare: number } {
  const roomy = width >= 1000
  const compact = width < 760
  const teamWidth = roomy ? 176 : compact ? 128 : 136
  const providerWidth = roomy ? 176 : compact ? 124 : 136
  const aliasLabelWidth = roomy ? 132 : compact ? 88 : 104

  // Rows. Lanes move closer together when there are many teams and models.
  const usersOf = (alias: string) => network.teams.filter((team) => team.aliases.includes(alias)).map((team) => team.name)
  const most = Math.max(1, ...network.aliases.map((alias) => usersOf(alias.name).length))
  const teamGap = clamp((680 / Math.max(1, network.aliases.length) - ALIAS_GAP) / most, 4, 9)
  const gap = mode === 'trunk' ? 8 : teamGap

  const routes = network.aliases.flatMap(({ name }) => routesOf(network, name).map((route) => ({ alias: name, ...route })))
  const strandsAt = new Map<string, string[]>()
  for (const provider of network.providers) {
    const names = network.teams
      .map((team) => team.name)
      .filter((team) => routes.some((route) => route.teams.includes(team) && route.chain.includes(provider)))
    strandsAt.set(provider, mode === 'lines' ? names : names.length > 0 ? [ALL] : [])
  }
  const mostStrands = Math.max(1, ...[...strandsAt.values()].map((list) => list.length))
  const height = Math.ceil(Math.max(
    minHeight,
    PAD_TOP + PAD_BOTTOM + Math.max(
      network.teams.length * TEAM_PITCH,
      network.aliases.length * (most * teamGap + ALIAS_GAP),
      network.providers.length * Math.max(PROVIDER_PITCH, mostStrands * gap + 28),
    ),
  ))
  const rows = (count: number, index: number) => middle(count, index, PAD_TOP, height - PAD_BOTTOM)
  const teamY = new Map(network.teams.map((team, i) => [team.name, rows(network.teams.length, i)]))

  // First fan: each team has one channel, from which it branches to its models.
  const centerY = height / 2
  let aliasShift = 0
  let fan1 = { order: [] as number[], clashes: Infinity }
  const laneIn = (alias: string, team: string, shift = aliasShift) => {
    const index = network.aliases.findIndex((candidate) => candidate.name === alias)
    const users = usersOf(alias)
    return lanes(rows(network.aliases.length, index) + shift, users.length, users.indexOf(team), teamGap)
  }
  for (const shift of nudges) {
    const nets = network.teams.map((team) => ({
      from: teamY.get(team.name)!,
      to: team.aliases.map((alias) => laneIn(alias, team.name, shift)),
      preference: Math.abs(teamY.get(team.name)! - centerY),
    }))
    const result = orderChannels(nets, Math.min(teamGap, 5) * 0.95)
    if (result.clashes < fan1.clashes) {
      fan1 = result
      aliasShift = shift
    }
    if (result.clashes === 0) break
  }
  const laneOut = (alias: string, strand: string) => {
    if (strand !== ALL) return laneIn(alias, strand)
    return rows(network.aliases.length, network.aliases.findIndex((candidate) => candidate.name === alias)) + aliasShift
  }

  // Second fan: every strand of a model runs to the provider that is tried first.
  const starts = network.aliases.flatMap(({ name }) => {
    const own = routes.filter((route) => route.alias === name)
    return [...new Set(own.flatMap(({ chain }) => chain.slice(0, 1)))].flatMap((provider) => {
      const users = usersOf(name).filter((team) => own.some((route) => route.chain[0] === provider && route.teams.includes(team)))
      const strands = mode === 'lines' ? users : users.length > 0 ? [ALL] : []
      return strands.map((strand, index, all) => ({ alias: name, provider, strand, users, index, size: all.length }))
    })
  })
  let providerShift = 0
  let fan2 = { order: [] as number[], clashes: Infinity }
  const laneAt = (provider: string, strand: string, shift = providerShift) => {
    const strands = strandsAt.get(provider)!
    const center = rows(network.providers.length, network.providers.indexOf(provider)) + shift
    return lanes(center, strands.length, strands.indexOf(strand), gap)
  }
  const nested = (down: boolean, index: number, size: number) => (down ? size - 1 - index : index)
  for (const shift of nudges) {
    const nets = starts.map((start) => {
      const from = laneOut(start.alias, start.strand)
      const to = laneAt(start.provider, start.strand, shift)
      const group = network.aliases.findIndex((alias) => alias.name === start.alias)
      return { from, to: [to], preference: group * 100 + nested(to > from, start.index, start.size) }
    })
    const result = orderChannels(nets, gap * 0.95)
    if (result.clashes < fan2.clashes) {
      fan2 = result
      providerShift = shift
    }
    if (result.clashes === 0) break
  }

  // Crossovers: one group per change of provider, sorted into zones by how often a request changed before.
  const crossings = new Map<string, Crossing>()
  for (const { alias, chain, teams } of routes) {
    if (teams.length === 0) continue
    for (let hop = 0; hop < chain.length - 1; hop++) {
      const [from, to] = [chain[hop]!, chain[hop + 1]!]
      const key = JSON.stringify([hop, from, to])
      const crossing = crossings.get(key) ?? { key, hop, from, to, aliases: [], teams: new Set<string>() }
      crossings.set(key, crossing)
      if (!crossing.aliases.includes(alias)) crossing.aliases.push(alias)
      teams.forEach((team) => crossing.teams.add(team))
    }
  }
  const zones: Crossing[][] = []
  for (const crossing of crossings.values()) (zones[crossing.hop] ??= []).push(crossing)
  const strandsBetween = ({ teams }: Crossing) =>
    mode === 'trunk' ? [ALL] : network.teams.map((team) => team.name).filter((name) => teams.has(name))

  // Columns.
  const groupGap = gap + 6
  const outer = (size: number) => CUT + PARALLEL * gap * size
  const margin = aliasLabelWidth / 2 + 6
  const teamChannels = Math.max(0, network.teams.length - 1)
  const tight = Math.max(teamGap, 6)
  const newBundle = (i: number) => i > 0 && starts[fan2.order[i]!]!.alias !== starts[fan2.order[i - 1]!]!.alias
  const fan2Width = Math.max(0, starts.length - 1) * gap + starts.filter((_, i) => newBundle(i)).length * 6
  const columns = zones.map((zone) => packColumns(zone, (provider) => network.providers.indexOf(provider)))
  const columnWidth = (column: Crossing[]) => (Math.max(...column.map((crossing) => strandsBetween(crossing).length)) - 1) * gap
  const zoneWidths = columns.map((list) => list.reduce((sum, column) => sum + columnWidth(column), 0) + (list.length - 1) * groupGap)
  const cutOut = outer(mostStrands)
  const fixed =
    teamWidth + CUT + teamChannels * tight + CUT + margin + margin + cutOut + fan2Width + cutOut +
    zoneWidths.reduce((sum, value) => sum + value + 2 * cutOut, 0) + APPROACH + BERTH + providerWidth
  const spare = width - fixed
  const channelGap = Math.min(12, tight + (Math.max(0, spare) * 0.15) / Math.max(1, teamChannels))
  const fan1Width = teamChannels * channelGap
  const slack = Math.max(0, spare - teamChannels * (channelGap - tight))
  // Spare width goes mostly around the models. Crossovers stay close to the signals they avoid.
  const zoneSlack = zones.length > 0 ? Math.min((slack * 0.2) / zones.length, 48) : 0
  const share = (slack - zoneSlack * zones.length) / 4

  const fan1X = teamWidth + CUT + share * 0.6
  const aliasX = fan1X + fan1Width + CUT + margin + share * 1.4
  const fan2X = aliasX + margin + cutOut + share * 0.8
  const zonesX = fan2X + fan2Width + cutOut + share * 1.2

  const teamChannel = new Map(fan1.order.map((net, i) => [network.teams[net]!.name, fan1X + i * channelGap]))
  const startKey = (alias: string, provider: string, strand: string) => JSON.stringify([alias, provider, strand])
  const startNets = new Map<string, Point[]>()
  let x = fan2X
  fan2.order.forEach((net, i) => {
    const start = starts[net]!
    if (i > 0) x += gap + (newBundle(i) ? 6 : 0)
    const from = laneOut(start.alias, start.strand)
    const to = laneAt(start.provider, start.strand)
    const rank = nested(to > from, start.index, start.size)
    startNets.set(startKey(start.alias, start.provider, start.strand), changeRows(
      [aliasX, from], [zonesX, to], x, CUT + PARALLEL * gap * rank, CUT + PARALLEL * gap * (start.size - 1 - rank),
    ))
  })

  const crossovers = new Map<string, { points: Point[]; crossing: Crossing; strand: string }>()
  let zoneX = zonesX
  columns.forEach((list, hop) => {
    let channel = zoneX + cutOut
    for (const column of list) {
      for (const crossing of column) {
        const strands = strandsBetween(crossing)
        strands.forEach((strand, index) => {
          const from = laneAt(crossing.from, strand)
          const to = laneAt(crossing.to, strand)
          const rank = nested(to > from, index, strands.length)
          const at = channel + rank * gap
          const lead = CUT + PARALLEL * gap * rank
          const trail = CUT + PARALLEL * gap * (strands.length - 1 - rank)
          const points = changeRows([at - lead, from], [at + trail, to], at, lead, trail)
          crossovers.set(JSON.stringify([crossing.key, strand]), { points, crossing, strand })
        })
      }
      channel += columnWidth(column) + groupGap
    }
    zoneX += zoneWidths[hop]! + 2 * cutOut + zoneSlack
  })
  const signalX = zoneX - (zones.length > 0 ? zoneSlack : 0) + APPROACH
  const platformX = signalX + BERTH

  // Ways.
  const strandFor = (team: string) => (mode === 'trunk' ? ALL : team)
  const row = (team: string): Point[] => [[0, teamY.get(team)!], [teamWidth, teamY.get(team)!]]
  const branch = (team: string, alias: string) =>
    changeRows([teamWidth, teamY.get(team)!], [aliasX, laneIn(alias, team)], teamChannel.get(team)!, CUT)

  const sidingX = 84
  const siding = (team: string): Point[] => {
    const y = teamY.get(team)!
    return [[SIDING_FROM, y], [SIDING_FROM + 14, y + 14], [sidingX, y + 14]]
  }

  const trace = (journey: Journey): Piece[] => {
    const { team, alias, hops, end } = journey
    const y = teamY.get(team)!
    const along = (from: number, to: number): Piece => ({
      key: JSON.stringify(['row', team]), strand: team, points: [[from, y], [to, y]], lane: { y, from, to },
    })
    if (end === 'refused') return [along(0, SIDING_FROM), { key: JSON.stringify(['siding', team]), strand: team, points: siding(team), bends: true, deadEnd: true }]
    const whole: Piece[] = [
      along(0, teamWidth),
      { key: JSON.stringify(['branch', team, alias]), strand: team, points: branch(team, alias) },
    ]
    const strand = strandFor(team)
    let at = zonesX
    hops.forEach(({ provider, entered }, hop) => {
      if (hop === 0) {
        whole.push({ key: JSON.stringify(['start', alias, provider, strand]), strand, points: startNets.get(startKey(alias, provider, strand))! })
      }
      const y = laneAt(provider, strand)
      const piece = (from: number, to: number, stub = false): Piece => ({
        key: JSON.stringify(['lane', provider, strand]), strand, points: [[from, y], [to, y]], stub,
        // After a crossover the lane is drawn from where the rounded bend has reached it.
        lane: { y, from: Math.min(to, hop > 0 && !stub ? from + RUN : from), to },
      })
      const next = hops[hop + 1]
      const reach = entered ? platformX : signalX
      if (!next) {
        whole.push(piece(at, reach))
        return
      }
      const key = JSON.stringify([JSON.stringify([hop, provider, next.provider]), strand])
      const { points } = crossovers.get(key)!
      whole.push(piece(at, points[0]![0]), piece(points[0]![0], reach, true))
      whole.push({ key: JSON.stringify(['cross', key]), strand, points, bends: true })
      at = points.at(-1)![0]
    })
    return whole
  }

  // Unlit track.
  const named = (strand: string, users: string[]) => (strand === ALL ? users : [strand])
  const quiet: Quiet[] = []
  for (const team of network.teams) {
    for (const alias of team.aliases) {
      const own = routes.filter((route) => route.alias === alias && route.teams.includes(team.name))
      quiet.push({
        key: JSON.stringify(['branch', team.name, alias]), d: toPath([...row(team.name), ...branch(team.name, alias)]),
        teams: [team.name], aliases: [alias], providers: own.flatMap((route) => route.chain),
      })
    }
    if (team.aliases.length === 0) quiet.push({ key: JSON.stringify(['row', team.name]), d: toPath(row(team.name)), teams: [team.name], aliases: [], providers: [] })
  }
  for (const { alias, provider, strand, users } of starts) {
    quiet.push({
      key: JSON.stringify(['start', alias, provider, strand]), d: toPath(startNets.get(startKey(alias, provider, strand))!),
      teams: named(strand, users), aliases: [alias], providers: [provider],
    })
  }
  for (const [key, { points, crossing, strand }] of crossovers) {
    quiet.push({
      key, d: toPath(withRunIn(points)), aliases: crossing.aliases, providers: [crossing.to],
      teams: named(strand, [...crossing.teams]),
    })
  }
  for (const provider of network.providers) {
    const through = routes.filter((route) => route.chain.includes(provider))
    const aliases = [...new Set(through.map((route) => route.alias))]
    for (const strand of strandsAt.get(provider)!) {
      const entries = [
        ...starts.filter((start) => start.provider === provider && start.strand === strand).map(() => zonesX),
        ...[...crossovers.values()].filter((way) => way.crossing.to === provider && way.strand === strand).map((way) => way.points.at(-1)![0] + RUN),
      ]
      const y = laneAt(provider, strand)
      quiet.push({
        key: JSON.stringify(['lane', provider, strand]), d: toPath([[Math.min(platformX, ...entries), y], [platformX, y]]),
        teams: named(strand, through.flatMap((route) => route.teams)), aliases, providers: [provider],
      })
    }
  }

  const stop = (name: string, center: number, count: number, step: number): Stop => {
    const half = (Math.max(1, count) - 1) * step / 2
    return { name, y: center, top: center - half, bottom: center + half }
  }
  const layout: TrackLayout = {
    mode, width, height, teamWidth, sidingX, aliasX, aliasLabelWidth, signalX, platformX, quiet, trace,
    teams: network.teams.map((team) => stop(team.name, teamY.get(team.name)!, 1, 0)),
    aliases: network.aliases.map(({ name }, i) => stop(name, rows(network.aliases.length, i) + aliasShift, usersOf(name).length, teamGap)),
    providers: network.providers.map((name, i) => stop(name, rows(network.providers.length, i) + providerShift, strandsAt.get(name)!.length, gap)),
    spacing: { teams: teamGap, providers: gap },
  }
  return { layout, spare }
}

/** Crossovers that do not meet can stand above each other in one column. */
function packColumns(zone: readonly Crossing[], rowOf: (provider: string) => number): Crossing[][] {
  const columns: Crossing[][] = []
  const span = ({ from, to }: Crossing) => [rowOf(from), rowOf(to)].sort((a, b) => a - b) as [number, number]
  for (const crossing of zone) {
    const [top, bottom] = span(crossing)
    const free = columns.find((column) => column.every((other) => span(other)[0] > bottom || span(other)[1] < top))
    if (free) free.push(crossing)
    else columns.push([crossing])
  }
  return columns
}

/** The whole way as one line for a train, without the dead ends. */
export const wayOf = (pieces: readonly Piece[]): string =>
  toPath(pieces.filter((piece) => !piece.stub).flatMap((piece) => piece.points))

export const onQuiet = (track: Quiet, { team, model, provider }: Focus) =>
  (!team || track.teams.includes(team)) &&
  (!model || track.aliases.includes(model)) &&
  (!provider || track.providers.includes(provider))
