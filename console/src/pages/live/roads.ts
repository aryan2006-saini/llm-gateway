import type { Place, Step } from './steps'
import { placeOf } from './steps'

export type Tone = 'idle' | 'open' | 'clear' | 'stop'
export interface Spot { place: Place; x: number; y: number }
export interface Road { to: Place; d: string; tone: Tone; /** Nothing was sent this way. */ skipped: boolean; /** Where on the road the time it took is written. */ mid: { x: number; y: number }; /** Turn in which it lights up. */ order: number }

/** Narrower than this, the way goes from top to bottom. */
export const TALL_BELOW = 520

const spread = (index: number, count: number, from: number, to: number) => (count === 1 ? (from + to) / 2 : from + ((to - from) * index) / (count - 1))

/** Places in pixels. App, gateway and providers follow the way of a request; Redis stands beside it. */
export function spotsOf(providers: readonly string[], width: number, height: number): Spot[] {
  const tall = width < TALL_BELOW
  const at = (place: Place, x: number, y: number): Spot => ({ place, x: Math.round((x / 100) * width), y: Math.round((y / 100) * height) })
  // With one provider, or two, they stand closer to the gateway's own height.
  const edge = providers.length > 4 ? 11 : 17
  return tall
    ? [at('app', 50, 9), at('gateway', 50, 37), at('store', 17, 37), ...providers.map((name, i) => at(placeOf(name), spread(i, providers.length, edge, 100 - edge), 76))]
    : [at('app', 12, 42), at('gateway', 44, 42), at('store', 44, 84), ...providers.map((name, i) => at(placeOf(name), 88, spread(i, providers.length, 12, 84)))]
}

const round = (value: number) => Math.round(value * 10) / 10

function between(a: Spot, b: Spot, tall: boolean) {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const one = tall ? [a.x, a.y + dy * 0.6] : [a.x + dx * 0.5, a.y]
  const two = tall ? [b.x, b.y - dy * 0.45] : [b.x - dx * 0.5, b.y]
  // From top to bottom the names stand on the way, so there the time goes further down.
  const t = tall ? 0.72 : 0.5
  const along = (p: number, q: number, r: number, s: number) =>
    round((1 - t) ** 3 * p + 3 * (1 - t) ** 2 * t * q + 3 * (1 - t) * t ** 2 * r + t ** 3 * s)
  return {
    d: `M${a.x} ${a.y}C${round(one[0]!)} ${round(one[1]!)} ${round(two[0]!)} ${round(two[1]!)} ${b.x} ${b.y}`,
    mid: { x: along(a.x, one[0]!, two[0]!, b.x), y: along(a.y, one[1]!, two[1]!, b.y) },
  }
}

/** All roads from the gateway, coloured by what has happened up to step `index`. Lit ones come last, to lie on top. */
export function roadsOf(spots: readonly Spot[], steps: readonly Step[], index: number, tall: boolean): Road[] {
  const gateway = spots.find(({ place }) => place === 'gateway')!
  const past = steps.slice(0, index + 1)
  return spots
    .filter((spot) => spot !== gateway)
    .map((spot): Road => {
      const visits = past.filter(({ place }) => place === spot.place)
      const last = visits.at(-1)
      const own = spot.place === 'app' || spot.place === 'store'
      // The road to the app is the request's first way; how it ended is said at the app itself.
      const tone: Tone = spot.place === 'app' ? (index > 0 ? 'open' : 'idle')
        : !last ? 'idle'
        : last.tone ?? 'open'
      const line = between(spot.place === 'app' ? spot : gateway, spot.place === 'app' ? gateway : spot, tall)
      return { to: spot.place, tone, skipped: visits.length > 0 && visits.every((step) => step.skipped), ...line, order: own ? (spot.place === 'app' ? 0 : 1) : 2 + past.findIndex(({ place }) => place === spot.place) }
    })
    .sort((a, b) => Number(a.tone !== 'idle') - Number(b.tone !== 'idle') || a.order - b.order)
}
