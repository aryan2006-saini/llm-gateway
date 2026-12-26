import { type ComponentProps, type MouseEvent, useCallback, useMemo, useSyncExternalStore } from 'react'

/** Paths inside the console start with "/" and leave out the "/console" base. */
const BASE = import.meta.env.BASE_URL.replace(/\/$/, '')
const CHANGED = 'console:navigate'

function subscribe(onChange: () => void) {
  addEventListener('popstate', onChange)
  addEventListener(CHANGED, onChange)
  return () => {
    removeEventListener('popstate', onChange)
    removeEventListener(CHANGED, onChange)
  }
}

export const toHref = (path: string) => (path === '/' ? `${BASE}/` : BASE + path)

export function navigate(path: string, { replace = false } = {}) {
  const href = toHref(path)
  if (href === location.pathname + location.search) return
  history[replace ? 'replaceState' : 'pushState'](null, '', href)
  dispatchEvent(new Event(CHANGED))
}

/** The current path without the base and without a trailing slash: "/", "/teams". */
export function usePath(): string {
  const pathname = useSyncExternalStore(subscribe, () => location.pathname)
  const path = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname
  return path.replace(/\/+$/, '') || '/'
}

/**
 * One query parameter, for state worth linking to, such as an open request or a filter.
 * Changing it replaces the history entry unless `push` is set.
 */
export function useSearchParam(name: string) {
  const search = useSyncExternalStore(subscribe, () => location.search)
  const value = useMemo(() => new URLSearchParams(search).get(name), [search, name])
  const setValue = useCallback(
    (next: string | null, { push = false } = {}) => {
      const params = new URLSearchParams(location.search)
      if (next === null) params.delete(name)
      else params.set(name, next)
      const query = params.toString()
      const path = location.pathname.slice(BASE.length) || '/'
      navigate(query ? `${path}?${query}` : path, { replace: !push })
    },
    [name],
  )
  return [value, setValue] as const
}

type LinkProps = Omit<ComponentProps<'a'>, 'href'> & { to: string }

/** A link inside the console. New-tab clicks stay with the browser. */
export function Link({ to, onClick, ...props }: LinkProps) {
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    const newTab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    if (event.defaultPrevented || event.button !== 0 || newTab || props.target) return
    event.preventDefault()
    navigate(to)
  }
  return <a {...props} href={toHref(to)} onClick={follow} />
}
