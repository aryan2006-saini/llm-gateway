import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParam } from '@/lib/router'
import { isRefused } from '@/lib/minute'
import { hasFailedOver } from '@/lib/signals'
import type { RequestRow } from '@/lib/types'

export type Kind = 'any' | 'rerouted' | 'refused'

export const KINDS: { value: Kind; label: string; nothing: string }[] = [
  { value: 'any', label: 'Latest', nothing: 'No requests yet' },
  { value: 'rerouted', label: 'Rerouted', nothing: 'No request was rerouted lately' },
  { value: 'refused', label: 'Refused', nothing: 'No request was refused lately' },
]

const IS: Record<Kind, (row: RequestRow) => boolean> = { any: () => true, rerouted: hasFailedOver, refused: isRefused }

/** Long enough to read one call before the next one takes its place. */
export const HOLD_MS = 6000

/**
 * The call on the map. It follows the traffic, one call every few seconds, until the reader holds
 * one. A held call is in the address: /?call=req_...
 */
export function useCall(feed: readonly RequestRow[] | undefined) {
  const [held, setHeld] = useSearchParam('call')
  const [kind, setKindOnly] = useState<Kind>('any')
  const [shown, setShown] = useState<RequestRow | null>(null)
  const since = useRef(0)
  // The held call can leave the feed while it is being read.
  const kept = useRef<RequestRow | null>(null)

  const newest = feed?.findLast(IS[kind]) ?? null
  const fits = shown !== null && IS[kind](shown)
  useEffect(() => {
    if (held !== null || newest === null || newest === shown) return
    const show = () => {
      since.current = Date.now()
      setShown(newest)
    }
    const wait = fits ? since.current + HOLD_MS - Date.now() : 0
    if (wait <= 0) return show()
    const timer = setTimeout(show, wait)
    return () => clearTimeout(timer)
  }, [held, newest, shown, fits])

  const found = held === null ? undefined : (feed?.find((row) => row.id === held) ?? (shown?.id === held ? shown : undefined))
  if (found) kept.current = found
  const call = held === null ? (fits ? shown : newest) : (found ?? (kept.current?.id === held ? kept.current : null))

  const hold = useCallback((row: RequestRow) => {
    kept.current = row
    setHeld(row.id)
  }, [setHeld])
  const follow = useCallback(() => {
    since.current = 0
    setHeld(null)
  }, [setHeld])
  const setKind = useCallback((next: Kind) => {
    setKindOnly(next)
    follow()
  }, [follow])
  return { call, kind, setKind, following: held === null, missing: held !== null && feed !== undefined && call === null, hold, follow }
}
