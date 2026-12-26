import { useEffect, useRef } from 'react'
import type { RequestRow } from '@/lib/types'
import { useReducedMotion } from './use-traffic'

const LENGTH = 16
const PX_PER_SECOND = 560
const AT_ONCE = 8
/** Older requests get no train. After a hidden tab there is a backlog, and replaying it would be a lie. */
const FRESH_MS = 3000

interface TrainsProps {
  /** Oldest first. The rows that are there at the start get no train. */
  rows: readonly RequestRow[]
  now: number
  /** Path data of a request's way, or null if it has none in this diagram. Keep the function stable. */
  wayOf: (row: RequestRow) => string | null
}

/**
 * One short train per finished request, along the way it took. Drawn outside React, so a moving
 * train renders nothing. It adds no information: the lines and figures say the same.
 */
export function Trains({ rows, now, wayOf }: TrainsProps) {
  const group = useRef<SVGGElement>(null)
  const seen = useRef<string | null>(null)
  const still = useReducedMotion()
  const clock = useRef(now)
  useEffect(() => {
    clock.current = now
  })

  // Trains of an old layout or of a time with motion must not go on.
  useEffect(() => {
    const element = group.current
    return () => element?.replaceChildren()
  }, [wayOf, still])

  useEffect(() => {
    const newest = rows.at(-1)?.cursor_id ?? ''
    const last = seen.current
    seen.current = newest
    if (last === null || last === newest || still || document.hidden || !group.current) return
    const fresh = rows
      .slice(rows.findLastIndex((row) => row.cursor_id === last) + 1)
      .filter((row) => row.at + row.latency_ms > clock.current - FRESH_MS)
    const first = fresh[0]
    for (const row of fresh) {
      if (group.current.childElementCount >= AT_ONCE) break
      const way = wayOf(row)
      // Requests of one poll set off as far apart as they finished.
      if (way) depart(group.current, way, Math.min(900, row.at + row.latency_ms - first!.at - first!.latency_ms))
    }
  }, [rows, still, wayOf])

  return <g ref={group} className="fill-none stroke-ink" />
}

function depart(group: SVGGElement, way: string, delay: number) {
  const train = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  train.setAttribute('d', way)
  train.setAttribute('stroke-width', '7')
  group.append(train)
  const length = train.getTotalLength()
  train.setAttribute('stroke-dasharray', `${LENGTH} ${length + LENGTH}`)
  // Waiting out of sight before the start of the line.
  train.setAttribute('stroke-dashoffset', String(LENGTH))
  train.animate(
    { strokeDashoffset: [LENGTH, -length] },
    { duration: (length / PX_PER_SECOND) * 1000, delay: Math.max(0, delay), fill: 'both', easing: 'cubic-bezier(0.3, 0, 0.7, 1)' },
  ).onfinish = () => train.remove()
}
