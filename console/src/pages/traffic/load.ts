import { toPath, withRunIn } from './geometry'
import { type Flow, type Focus, inFocus } from '@/lib/journeys'
import type { Piece, TrackLayout } from './layout'

export type Weight = 0 | 1 | 2 | 3

/** Three steps are as many as the eye tells apart. */
export function weightOf(count: number, total: number): Weight {
  if (count === 0 || total === 0) return 0
  const share = count / total
  return share < 0.1 ? 1 : share < 0.35 ? 2 : 3
}

export interface Lit {
  key: string
  strand: string
  d: string
  count: number
  weight: Weight
  siding: boolean
  /** Weight of the part that belongs to what is highlighted. */
  focused: Weight
}

/** How much traffic each piece of track carried. Pieces of the same track add up. */
export function litTrack(layout: TrackLayout, flows: readonly Flow[], focus: Focus): Lit[] {
  const total = flows.reduce((sum, flow) => sum + flow.count, 0)
  const tracks = new Map<string, { piece: Piece; count: number; inside: number }>()
  const laneUse = new Map<string, { piece: Piece; count: number; inside: number }[]>()
  for (const { journey, count } of flows) {
    const inside = inFocus(journey, focus) ? count : 0
    for (const piece of layout.trace(journey)) {
      if (piece.lane) {
        const uses = laneUse.get(piece.key) ?? []
        uses.push({ piece, count, inside })
        laneUse.set(piece.key, uses)
        continue
      }
      const track = tracks.get(piece.key)
      if (track) {
        track.count += count
        track.inside += inside
      } else tracks.set(piece.key, { piece, count, inside })
    }
  }

  const lit = (key: string, piece: Piece, points: Piece['points'], count: number, inside: number): Lit => ({
    key, strand: piece.strand, d: toPath(piece.bends ? withRunIn(points, piece.deadEnd) : points), count, siding: key.startsWith('["siding"'),
    weight: weightOf(count, total), focused: weightOf(inside, total),
  })
  const result = [...tracks].map(([key, { piece, count, inside }]) => lit(key, piece, piece.points, count, inside))

  // Requests join and leave a lane at the crossovers, so a lane can change weight on the way.
  for (const [key, uses] of laneUse) {
    const { piece } = uses[0]!
    const { y } = piece.lane!
    const stops = [...new Set(uses.flatMap(({ piece }) => [piece.lane!.from, piece.lane!.to]))].sort((a, b) => a - b)
    // Neighbours of equal weight are one piece: a joint would show as a dent in the line.
    let open: { from: number; to: number; count: number; inside: number } | null = null
    const close = () => {
      if (open) result.push(lit(`${key}${open.from}`, piece, [[open.from, y], [open.to, y]], open.count, open.inside))
      open = null
    }
    for (let i = 1; i < stops.length; i++) {
      const [from, to] = [stops[i - 1]!, stops[i]!]
      const here = uses.filter(({ piece }) => piece.lane!.from <= from && piece.lane!.to >= to)
      const count = here.reduce((sum, use) => sum + use.count, 0)
      if (count === 0) {
        close()
        continue
      }
      const inside = here.reduce((sum, use) => sum + use.inside, 0)
      if (open && weightOf(open.count, total) === weightOf(count, total) && weightOf(open.inside, total) === weightOf(inside, total)) {
        open.to = to
        continue
      }
      close()
      open = { from, to, count, inside }
    }
    close()
  }
  return result
}
