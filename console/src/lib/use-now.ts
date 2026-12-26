import { useEffect, useState } from 'react'

/** The current time, for "12 s ago" texts. Call it low in the tree: it re-renders on every tick. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}
