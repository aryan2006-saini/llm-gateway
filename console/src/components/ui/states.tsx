import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { describeError } from '@/lib/errors'
import { Button } from './button'
import { Lamp } from './signal'

interface EmptyStateProps {
  title: string
  /** What would fill this space, or how to fill it. */
  children?: ReactNode
  action?: ReactNode
  className?: string
}

export function EmptyState({ title, children, action, className }: EmptyStateProps) {
  return (
    <div className={cn('px-5 max-sm:px-4 py-10', className)}>
      <p className="font-semibold">{title}</p>
      {children && <div className="mt-1 max-w-prose text-ink-muted">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

interface ErrorStateProps {
  error: unknown
  onRetry?: () => void
  className?: string
}

/** A failed load. Keep showing old data instead when there is some: the menu says it is stale. */
export function ErrorState({ error, onRetry, className }: ErrorStateProps) {
  const { title, detail } = describeError(error)
  return (
    <div role="alert" className={cn('flex gap-2.5 px-5 max-sm:px-4 py-10', className)}>
      <Lamp state="stop" className="mt-0.75" />
      <div>
        <p className="font-semibold">{title}</p>
        <p className="mt-1 max-w-prose text-ink-muted">{detail}</p>
        {onRetry && (
          <Button className="mt-4" onClick={onRetry}>
            Try again
          </Button>
        )}
      </div>
    </div>
  )
}

/** A still placeholder. Size it like the content so nothing jumps. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('h-4 rounded-marker bg-rule', className)} />
}

/** Placeholder rows for a table or list, announced once as loading. */
export function SkeletonRows({ rows = 5, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" className="grid gap-4 px-5 max-sm:px-4 py-4">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex gap-6">
          <Skeleton className="w-24" />
          <Skeleton className="flex-1" />
          <Skeleton className="w-16" />
        </div>
      ))}
    </div>
  )
}
