/** Track geometry: only horizontal, vertical and 45 degree pieces, joined by rounded bends. */

export type Point = readonly [x: number, y: number]

/**
 * A way from `from` to `to` that changes rows at `x`. `lead` and `trail` are the sizes of the
 * 45 degree cuts at its two corners. A short change of rows becomes one diagonal.
 */
export function changeRows(from: Point, to: Point, x: number, lead: number, trail = lead): Point[] {
  const [x0, y0] = from
  const [x1, y1] = to
  const rise = Math.abs(y1 - y0)
  const down = Math.sign(y1 - y0)
  if (rise < 0.01) return [from, to]
  if (rise <= lead + trail) return [[x0, y0], [x - rise / 2, y0], [x + rise / 2, y1], [x1, y1]]
  return [[x0, y0], [x - lead, y0], [x, y0 + down * lead], [x, y1 - down * trail], [x + trail, y1], [x1, y1]]
}

/** Drops repeated points and points in the middle of a straight piece. */
export function simplify(points: readonly Point[]): Point[] {
  const result: Point[] = []
  for (const point of points) {
    const b = result.at(-1)
    if (b && Math.hypot(point[0] - b[0], point[1] - b[1]) < 0.01) continue
    const a = result.at(-2)
    if (a && b) {
      const cross = (b[0] - a[0]) * (point[1] - b[1]) - (b[1] - a[1]) * (point[0] - b[0])
      const ahead = (b[0] - a[0]) * (point[0] - b[0]) + (b[1] - a[1]) * (point[1] - b[1]) > 0
      if (Math.abs(cross) < 0.01 && ahead) result.pop()
    }
    result.push(point)
  }
  return result
}

/** Length of the straight runs that `withRunIn` adds. */
export const RUN = 9

/** The same way with a straight run before it, and after it unless it is a dead end, so that its outer corners are rounded too. */
export function withRunIn(points: readonly Point[], deadEnd = false): Point[] {
  const first = points[0]!
  const last = points.at(-1)!
  return [[first[0] - RUN, first[1]], ...points, ...(deadEnd ? [] : [[last[0] + RUN, last[1]] as const])]
}

const round = (value: number) => Math.round(value * 100) / 100

/** SVG path data with every corner rounded. */
export function toPath(points: readonly Point[], radius = 9): string {
  const line = simplify(points)
  const first = line[0]
  if (!first) return ''
  let d = `M${round(first[0])} ${round(first[1])}`
  for (let i = 1; i < line.length; i++) {
    const [x, y] = line[i]!
    const next = line[i + 1]
    if (!next) {
      d += `L${round(x)} ${round(y)}`
      break
    }
    const [px, py] = line[i - 1]!
    const before = Math.hypot(x - px, y - py)
    const after = Math.hypot(next[0] - x, next[1] - y)
    // A piece between two corners is shared by both; one at an end belongs to its only corner.
    const cut = Math.min(radius, i === 1 ? before : before / 2, i === line.length - 2 ? after : after / 2)
    const at = (towards: Point, length: number) =>
      `${round(x + ((towards[0] - x) * cut) / length)} ${round(y + ((towards[1] - y) * cut) / length)}`
    d += `L${at([px, py], before)}Q${round(x)} ${round(y)} ${at(next, after)}`
  }
  return d
}

export interface Net {
  /** Row where it comes in on the left. */
  from: number
  /** Rows where it leaves on the right. */
  to: readonly number[]
  /** Nets with a lower number go further left if nothing speaks against it. */
  preference: number
}

/**
 * Puts nets into vertical channels, left to right, so that no two share a piece of a row. If one net
 * comes in on the row where another leaves, the first must turn off before the second arrives.
 * `clashes` counts the cases where that was impossible.
 */
export function orderChannels(nets: readonly Net[], clearance: number): { order: number[]; clashes: number } {
  const before = nets.map((net, i) =>
    nets.flatMap((other, j) =>
      i !== j && net.to.some((row) => Math.abs(row - other.from) < clearance && Math.abs(net.from - row) > 0.01) ? [j] : [],
    ),
  )
  const open = new Set(nets.keys())
  const order: number[] = []
  let clashes = 0
  while (open.size > 0) {
    const free = [...open].filter((i) => !before[i]!.some((j) => open.has(j)))
    if (free.length === 0) clashes++
    const next = (free.length > 0 ? free : [...open]).reduce((a, b) =>
      nets[b]!.preference < nets[a]!.preference ? b : a,
    )
    open.delete(next)
    order.push(next)
  }
  return { order, clashes }
}
