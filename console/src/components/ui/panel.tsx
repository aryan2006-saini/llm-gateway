import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

interface PageHeaderProps {
  title: string
  description?: ReactNode
  actions?: ReactNode
}

/** The page's h1. The shell moves focus to it after navigation. */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 max-sm:mb-4 short:mb-3">
      <div className="min-w-0">
        <h1 tabIndex={-1} className="text-3xl font-bold max-sm:text-2xl">
          {title}
        </h1>
        {description && <p className="mt-1 max-w-prose text-ink-muted">{description}</p>}
      </div>
      {actions}
    </header>
  )
}

interface PanelProps {
  title: string
  /** Shown at the right of the title: a filter, a button, a count. */
  actions?: ReactNode
  children: ReactNode
  /** Lets a table or diagram run to the edges. */
  flush?: boolean
  className?: string
}

/** A solid surface for content. Do not nest panels. */
export function Panel({ title, actions, children, flush, className }: PanelProps) {
  return (
    <section aria-label={title} className={cn('min-w-0 overflow-clip rounded-surface bg-surface', className)}>
      <header className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-2.5 max-sm:px-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        {actions}
      </header>
      <div className={flush ? undefined : 'px-5 pt-1 pb-5 max-sm:px-4'}>{children}</div>
    </section>
  )
}
