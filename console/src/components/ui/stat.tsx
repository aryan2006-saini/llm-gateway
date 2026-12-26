import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

interface StatGroupProps {
  children: ReactNode
  /** On phones: one figure per line, name at the left and figure at the right, to save height. */
  lines?: boolean
  className?: string
}

/** A row of figures. Rules separate them; they are not cards. */
export function StatGroup({ children, lines, className }: StatGroupProps) {
  return (
    <dl className={cn('flex flex-wrap gap-x-8 gap-y-4', lines && 'stat-lines', className)}>{children}</dl>
  )
}

interface StatProps {
  label: string
  value: ReactNode
  /** A short comparison or limit, such as "of $5.00". */
  detail?: ReactNode
  className?: string
}

/** One figure. Use it inside a StatGroup. */
export function Stat({ label, value, detail, className }: StatProps) {
  return (
    <div className={cn('min-w-24', className)}>
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-xl font-semibold">{value}</span>
        {detail && <span className="text-sm text-ink-muted">{detail}</span>}
      </dd>
    </div>
  )
}
