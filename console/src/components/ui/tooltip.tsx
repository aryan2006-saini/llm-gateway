import { type ReactElement, type ReactNode, cloneElement, createContext, use, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const Delay = createContext(400)

/** Sets how long a pointer rests on something before its tooltip opens. */
export function TooltipProvider({ delayDuration = 400, children }: { delayDuration?: number; children: ReactNode }) {
  return <Delay value={delayDuration}>{children}</Delay>
}

const GAP = 6
const EDGE = 8

interface TooltipProps {
  content: ReactNode
  /** One focusable element. Touch screens get no tooltip, so never hide needed facts in one. */
  children: ReactElement<{ 'aria-describedby'?: string }>
  side?: 'top' | 'right' | 'bottom' | 'left'
}

/**
 * Opens on keyboard focus at once and on hover after a delay. Escape closes it, and the pointer may
 * move onto it. Written by hand because Radix's brings a positioning engine four times its size.
 */
export function Tooltip({ content, children, side = 'top' }: TooltipProps) {
  const id = useId()
  const delay = use(Delay)
  const anchor = useRef<HTMLSpanElement>(null)
  const bubble = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [open, setOpen] = useState(false)

  const change = (next: boolean, after: number) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(next), after)
  }
  useEffect(() => () => clearTimeout(timer.current), [])

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close()
    addEventListener('keydown', onKey)
    addEventListener('scroll', close, true)
    return () => {
      removeEventListener('keydown', onKey)
      removeEventListener('scroll', close, true)
    }
  }, [open])

  useLayoutEffect(() => {
    const target = anchor.current?.firstElementChild?.getBoundingClientRect()
    const box = bubble.current
    if (!open || !target || !box) return
    const { offsetWidth: width, offsetHeight: height } = box
    const across = side === 'left' || side === 'right'
    let x = across ? (side === 'left' ? target.left - width - GAP : target.right + GAP) : target.left + (target.width - width) / 2
    let y = across ? target.top + (target.height - height) / 2 : side === 'top' ? target.top - height - GAP : target.bottom + GAP
    if (side === 'top' && y < EDGE) y = target.bottom + GAP
    if (side === 'bottom' && y + height > innerHeight - EDGE) y = target.top - height - GAP
    x = Math.max(EDGE, Math.min(x, document.documentElement.clientWidth - width - EDGE))
    box.style.translate = `${Math.round(x)}px ${Math.round(y)}px`
  }, [open, side, content])

  return (
    <span
      ref={anchor}
      className="contents"
      onPointerEnter={(event) => event.pointerType === 'mouse' && change(true, delay)}
      onPointerLeave={() => change(false, 100)}
      onPointerDown={() => change(false, 0)}
      onFocus={(event) => event.target.matches(':focus-visible') && change(true, 0)}
      onBlur={() => change(false, 0)}
    >
      {open ? cloneElement(children, { 'aria-describedby': id }) : children}
      {open && createPortal(
        <div
          ref={bubble}
          id={id}
          role="tooltip"
          className="fixed top-0 left-0 z-60 w-max max-w-72 rounded-control bg-(--tooltip-bg) px-2.5 py-1.5 text-sm text-(--tooltip-ink) shadow-popover"
        >
          {content}
        </div>,
        document.body,
      )}
    </span>
  )
}
