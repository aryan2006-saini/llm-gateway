import { expect, it } from 'vitest'
import { cases, request, state } from '@/test/fixtures'
import { type Point, changeRows, orderChannels, simplify, toPath } from './geometry'
import { type Network, flowsOf, journeyOf, networkOf } from '@/lib/journeys'
import { MIN_WIDTH, type Piece, type TrackLayout, fits, layoutTrack, wayOf } from './layout'
import { litTrack, weightOf } from './load'

const names = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => `${prefix}${i}`)

/** Every team may use every model, and every model fails over through all providers. */
function mesh(teams: number, aliases: number, providers: number): Network {
  const models = names(aliases, 'model')
  const all = names(providers, 'provider')
  return {
    teams: names(teams, 'team').map((name) => ({ name, aliases: models })),
    aliases: models.map((name, i) => ({ name, chains: [all.map((_, j) => all[(i + j) % providers]!)] })),
    providers: all,
  }
}

const WIDTHS = [MIN_WIDTH, 940, 1390]
const fitting = (network: Network) => WIDTHS.filter((width) => fits(network, width))

const everyWay = (network: Network, layout: TrackLayout): Piece[][] =>
  network.teams.flatMap((team) =>
    network.aliases.flatMap((alias) =>
      alias.chains[0]!.map((_, last) =>
        layout.trace({
          key: '', team: team.name, alias: alias.name, end: 'served',
          hops: alias.chains[0]!.slice(0, last + 1).map((provider) => ({ provider, entered: true })),
        }),
      ),
    ),
  )

const sizes = [1, 2, 4, 7, 12].flatMap((t) => [1, 2, 5, 8].flatMap((a) => [1, 2, 3, 6].map((p) => [t, a, p] as const)))

it.each(sizes)('draws %i teams, %i models and %i providers inside the frame, in octilinear pieces', (t, a, p) => {
  const network = mesh(t, a, p)
  for (const width of fitting(network)) {
    const layout = layoutTrack(network, width)
    for (const pieces of everyWay(network, layout)) {
      const line = pieces.filter((piece) => !piece.stub).flatMap((piece) => piece.points)
      for (const [i, [x, y]] of line.entries()) {
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x).toBeLessThanOrEqual(width)
        expect(y).toBeGreaterThan(0)
        expect(y).toBeLessThan(layout.height)
        const before = line[i - 1]
        if (!before) continue
        const [dx, dy] = [x - before[0], Math.abs(y - before[1])]
        expect(dx).toBeGreaterThan(-0.01) // Never backwards.
        expect(dx < 0.01 || dy < 0.01 || Math.abs(dx - dy) < 0.01).toBe(true)
      }
    }
  }
})

it.each(sizes)('keeps the labels of %i teams, %i models and %i providers apart', (t, a, p) => {
  const network = mesh(t, a, p)
  for (const width of fitting(network)) {
    const layout = layoutTrack(network, width)
    const apart = (tops: number[], heights: number) => tops.slice(1).every((top, i) => top - tops[i]! >= heights)
    expect(apart(layout.teams.map((stop) => stop.y), 46)).toBe(true)
    expect(apart(layout.providers.map((stop) => stop.y), 54)).toBe(true)
    layout.aliases.slice(1).forEach((stop, i) => expect(stop.top - 34).toBeGreaterThanOrEqual(layout.aliases[i]!.bottom + 1))
    expect(layout.aliasX - layout.aliasLabelWidth / 2).toBeGreaterThan(layout.teamWidth)
    expect(layout.platformX + 110).toBeLessThan(width)
  }
})

const upright = (ways: Piece[][]) =>
  ways.map((pieces) => pieces.map((piece) => ({ ...piece, points: piece.points.map(([x, y]): Point => [y, x]) })))

/** Horizontal pieces of different teams that lie on top of each other. */
function overlaps(ways: Piece[][]): number {
  const runs = new Map<string, { strand: string; y: number; from: number; to: number }>()
  for (const { strand, points } of ways.flat()) {
    points.slice(1).forEach(([x, y], i) => {
      const [px, py] = points[i]!
      if (Math.abs(y - py) < 0.01 && x !== px) {
        const [from, to] = [Math.min(px, x), Math.max(px, x)]
        runs.set([strand, y, from, to].join(), { strand, y, from, to })
      }
    })
  }
  const list = [...runs.values()].sort((a, b) => a.y - b.y)
  let count = 0
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length && list[j]!.y - list[i]!.y < 1.5; j++) {
      const [a, b] = [list[i]!, list[j]!]
      if (a.strand !== b.strand && Math.min(a.to, b.to) - Math.max(a.from, b.from) > 1) count++
    }
  }
  return count
}

it.each(sizes)('never runs two teams along the same track with %i teams, %i models and %i providers', (t, a, p) => {
  const network = mesh(t, a, p)
  for (const width of fitting(network)) {
    const ways = everyWay(network, layoutTrack(network, width))
    expect(overlaps(ways)).toBe(0)
    expect(overlaps(upright(ways))).toBe(0)
  }
})

it('gives every team its own line while there is room, and a shared trunk otherwise', () => {
  expect(layoutTrack(mesh(4, 2, 3), 1390).mode).toBe('lines')
  expect(layoutTrack(mesh(12, 8, 6), 1390).mode).toBe('trunk')
})

it.each(sizes)('has a track diagram on a wide screen for %i teams, %i models and %i providers', (t, a, p) => {
  expect(fits(mesh(t, a, p), 1390)).toBe(true)
})

it('has a track diagram on a small laptop and leaves phones to the strip', () => {
  expect(fits(mesh(4, 2, 3), 940)).toBe(true)
  expect(fits(mesh(1, 1, 1), 330)).toBe(false)
})

it('does not depend on traffic, so lines stay where they are', () => {
  const quiet = networkOf(state, [])
  expect(networkOf(state, flowsOf(Object.values(cases)))).toEqual(quiet)
})

it('adds teams, models and providers that only the request log still knows', () => {
  const row = request(1, { team: 'gone', model: 'old', attempts: [{ provider: 'retired', model: 'x', outcome: 'ok', ms: 1 }] })
  const network = networkOf(state, flowsOf([row]))
  expect(network.teams.at(-1)).toEqual({ name: 'gone', aliases: ['old'] })
  expect(network.providers).toContain('retired')
  expect(wayOf(layoutTrack(network, 1200).trace(journeyOf(row)))).toMatch(/^M0 /)
})

it('leads a pinned request straight to its provider, for its own team only', () => {
  const pinned = request(1, { team: 'billing', provider: 'ollama', attempts: [{ provider: 'ollama', model: 'x', outcome: 'ok', ms: 1 }] })
  const network = networkOf(state, flowsOf([pinned]))
  expect(network.aliases[0]!.learned).toEqual([{ chain: ['ollama'], teams: ['billing'] }])
  for (const width of [760, 1390]) {
    const layout = layoutTrack(network, width)
    const keys = layout.trace(journeyOf(pinned)).map((piece) => JSON.parse(piece.key) as string[])
    expect(keys.map(([kind]) => kind)).toEqual(['row', 'branch', 'start', 'lane']) // No crossover.
    expect(keys.at(-1)![1]).toBe('ollama')
    const starts = layout.quiet.filter((track) => track.key.startsWith('["start","fast","ollama"'))
    expect(starts.map((track) => track.teams)).toEqual([['billing']])
  }
})

const network = networkOf(state, [])
const layout = layoutTrack(network, 1390)
const yOf = (provider: string) => layout.providers.find((stop) => stop.name === provider)!

it('leads a failed-over request to the first signal and then to the next provider', () => {
  const pieces = layout.trace(journeyOf(cases.failedOver))
  expect(pieces.find((piece) => piece.stub)?.lane?.to).toBe(layout.platformX)
  const [x, y] = pieces.at(-1)!.points.at(-1)!
  expect(x).toBe(layout.platformX)
  expect(y).toBeGreaterThanOrEqual(yOf('anthropic').top)
  expect(y).toBeLessThanOrEqual(yOf('anthropic').bottom)
})

it('ends at the signal, not at the platform, when the circuit was open', () => {
  const stub = layout.trace(journeyOf(cases.skippedOpenCircuit)).find((piece) => piece.stub)
  expect(stub?.lane?.to).toBe(layout.signalX)
})

it('stops a refused request on a siding beside its team', () => {
  const points = layout.trace(journeyOf(cases.rateLimited)).flatMap((piece) => piece.points)
  expect(Math.max(...points.map(([x]) => x))).toBe(layout.sidingX)
})

it('adds up traffic per piece of track and dims what is out of focus', () => {
  const flows = flowsOf([cases.answered, cases.failedOver, cases.streamed, cases.rateLimited])
  const lit = litTrack(layout, flows, { team: 'search' })
  const branch = lit.find((track) => track.key === '["branch","search","fast"]')
  expect(branch).toMatchObject({ count: 2, weight: 3, focused: 3 })
  expect(lit.filter((track) => track.strand === 'research').every((track) => track.focused === 0)).toBe(true)
  // Both start towards openai; one leaves the lane at the crossover but was tried there as well. Drawn as one piece.
  expect(lit.filter((track) => track.key.startsWith('["lane","openai"')).map((track) => track.count)).toEqual([2])
})

it('has three weights', () => {
  expect([0, 9, 10, 34, 35, 100].map((count) => weightOf(count, 100))).toEqual([0, 1, 2, 2, 3, 3])
})

it('turns corners at 45 degrees and rounds them', () => {
  const points = changeRows([0, 0], [100, 60], 50, 10)
  expect(points).toEqual([[0, 0], [40, 0], [50, 10], [50, 50], [60, 60], [100, 60]])
  expect(changeRows([0, 0], [100, 12], 50, 10)).toEqual([[0, 0], [44, 0], [56, 12], [100, 12]])
  expect(simplify([[0, 0], [5, 0], [5, 0], [9, 0]] as Point[])).toEqual([[0, 0], [9, 0]])
  expect(toPath([[0, 0], [20, 0], [20, 20]], 5)).toBe('M0 0L15 0Q20 0 20 5L20 20')
})

it('lets a line turn off before another arrives on the same row', () => {
  const nets = [{ from: 0, to: [50], preference: 0 }, { from: 50, to: [90], preference: 1 }]
  expect(orderChannels(nets, 3)).toEqual({ order: [1, 0], clashes: 0 })
})
