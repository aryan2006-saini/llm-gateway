import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import type { SignalState } from '@/lib/signals'

const LAMPS: Record<SignalState, { color: string; shape: ReactNode }> = {
  clear: { color: 'text-signal-clear', shape: <circle cx="8" cy="8" r="5.5" fill="currentColor" /> },
  caution: {
    color: 'text-signal-caution',
    shape: (
      <path d="M8 2.5 14 13.5H2Z" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    ),
  },
  stop: {
    color: 'text-signal-stop',
    shape: <path d="M2.5 2.5h11v11h-11zM5 7v2h6V7z" fill="currentColor" fillRule="evenodd" />,
  },
  off: {
    color: 'text-signal-off',
    shape: <circle cx="8" cy="8" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.75" />,
  },
}

/** The lamp alone, for places where text next to it already says the state. */
export function Lamp({ state, className }: { state: SignalState; className?: string }) {
  const { color, shape } = LAMPS[state]
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn('size-3.5 shrink-0', color, className)}>
      {shape}
    </svg>
  )
}

interface SignalProps {
  state: SignalState
  /** Always say the state in words. */
  children: ReactNode
  /** Shows the lamp only. The words stay for screen readers. */
  hideLabel?: boolean
  className?: string
}

/** A state: its colour, its shape and its name. */
export function Signal({ state, children, hideLabel, className }: SignalProps) {
  return (
    <span className={cn('inline-flex items-start gap-1.5 align-bottom text-ink', className)}>
      <span className="flex h-[1lh] items-center">
        <Lamp state={state} />
      </span>
      <span className={hideLabel ? 'sr-only' : undefined}>{children}</span>
    </span>
  )
}
