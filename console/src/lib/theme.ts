import { useCallback, useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark'
const STORAGE_KEY = 'gateway-console.theme' // Also read by public/theme.js.
const root = document.documentElement

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}
const read = (): Theme => (root.dataset.theme === 'dark' ? 'dark' : 'light')

/** The current theme. It starts as the system's and is remembered once chosen. */
export function useTheme() {
  const theme = useSyncExternalStore(subscribe, read)
  const setTheme = useCallback((next: Theme) => {
    root.dataset.theme = next
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Blocked storage only means the choice is not remembered.
    }
  }, [])
  return { theme, setTheme }
}
