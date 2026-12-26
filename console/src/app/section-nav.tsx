import { Ellipsis } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { Link, usePath } from '@/lib/router'
import { SECTIONS, type Section } from './sections'

const ROW = 'flex min-h-11 items-center gap-3 rounded-[1rem] px-3 font-medium whitespace-nowrap [&_svg]:size-5 [&_svg]:shrink-0'
const TAB = 'flex min-h-13 w-full flex-col items-center justify-center gap-0.5 rounded-full px-1 text-xs font-medium whitespace-nowrap [&_svg]:size-5'
const LIT = 'bg-action text-on-action'
const UNLIT = 'hover:bg-(--glass-press)'

/** Every page, one below the other, in the floating menu at the left. */
export function SideNav() {
  const path = usePath()
  return (
    <nav aria-label="Pages">
      <ul className="grid gap-1">
        {SECTIONS.map(({ path: to, title, Icon }) => (
          <li key={to}>
            <Link to={to} aria-current={to === path ? 'page' : undefined} className={cn(ROW, to === path ? LIT : UNLIT)}>
              <Icon aria-hidden />
              {title}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/** As many tabs as fit beside "More" on the narrowest phone. */
const ON_PHONE = 4

/** Every page in a floating bar in reach of the thumb. On phones the last ones are behind "More". */
export function TabBar({ phone }: { phone: boolean }) {
  const path = usePath()
  const tabs = phone ? SECTIONS.slice(0, ON_PHONE) : SECTIONS
  const rest = phone ? SECTIONS.slice(ON_PHONE) : []
  return (
    <nav
      aria-label="Pages"
      className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-2xl px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] short:pb-1.5"
    >
      <ul className="glass flex gap-0.5 rounded-full p-1">
        {tabs.map(({ path: to, title, Icon }) => (
          <li key={to} className="min-w-0 flex-1">
            <Link to={to} aria-current={to === path ? 'page' : undefined} className={cn(TAB, 'short:min-h-11 short:flex-row short:gap-1.5', to === path ? LIT : UNLIT)}>
              <Icon aria-hidden />
              {title}
            </Link>
          </li>
        ))}
        {rest.length > 0 && <More sections={rest} path={path} />}
      </ul>
    </nav>
  )
}

function More({ sections, path }: { sections: readonly Section[]; path: string }) {
  const [open, setOpen] = useState(false)
  const item = useRef<HTMLLIElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const inside = sections.some((section) => section.path === path)

  useEffect(() => setOpen(false), [path])
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    const onPress = (event: PointerEvent) => {
      if (!item.current?.contains(event.target as Node)) setOpen(false)
    }
    addEventListener('keydown', onKey)
    addEventListener('pointerdown', onPress)
    return () => {
      removeEventListener('keydown', onKey)
      removeEventListener('pointerdown', onPress)
    }
  }, [open])

  return (
    <li ref={item} className="min-w-0 flex-1">
      <button ref={button} type="button" aria-expanded={open} className={cn(TAB, inside ? LIT : UNLIT)} onClick={() => setOpen(!open)}>
        <Ellipsis aria-hidden />
        More
      </button>
      {open && (
        // Solid, not glass: it covers the page and would lie over the glass of the bar.
        <ul className="absolute right-3 bottom-full mb-2 grid w-56 gap-1 rounded-surface bg-surface p-1.5 shadow-sheet">
          {sections.map(({ path: to, title, Icon }) => (
            <li key={to}>
              <Link
                to={to}
                aria-current={to === path ? 'page' : undefined}
                className={cn(ROW, to === path ? LIT : 'hover:bg-surface-hover')}
                onClick={() => setOpen(false)}
              >
                <Icon aria-hidden />
                {title}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}
