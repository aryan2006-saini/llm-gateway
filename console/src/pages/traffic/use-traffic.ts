import { useEffect, useMemo, useRef, useState } from 'react'
import { useGatewayState, useRequests } from '@/lib/queries'
import { useMedia } from '@/lib/use-media'
import { useNow } from '@/lib/use-now'

/**
 * The gateway's clock, because the browser's may be wrong and requests carry the gateway's times.
 * It stops when polling fails, so that the last known minute stays on screen.
 */
export function useGatewayClock(): number {
  const state = useGatewayState()
  const requests = useRequests()
  const tick = useNow()
  const offset = state.data ? state.data.generated_at - state.dataUpdatedAt : 0
  const now = (requests.isError && requests.dataUpdatedAt > 0 ? requests.dataUpdatedAt : tick) + offset
  const newest = requests.data?.rows.at(-1)
  return newest ? Math.max(now, newest.at + newest.latency_ms) : now
}

/** Width of an element's content box, null before it is measured, and how much the reader enlarged text. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState<number | null>(null)
  const [textScale, setTextScale] = useState(1)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      setWidth(Math.floor(element.clientWidth))
      setTextScale((parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width, textScale] as const
}

export const useReducedMotion = () => useMedia('(prefers-reduced-motion: reduce)')

/** The previous value for as long as `signature` stays the same. */
export function useStable<T>(value: T, signature: string): T {
  return useMemo(() => value, [signature])
}
