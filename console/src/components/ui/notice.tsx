import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import type { SignalState } from '@/lib/signals'
import { Lamp } from './signal'

interface NoticeProps {
  state: SignalState
  title: string
  children?: ReactNode
  className?: string
}

/** Something that changes how to read the whole page. Put it above the content it concerns. */
export function Notice({ state, title, children, className }: NoticeProps) {
  return (
    <div role="status" className={cn('mb-4 flex gap-2.5 rounded-surface bg-surface px-5 py-4', className)}>
      <Lamp state={state} className="mt-0.75" />
      <div>
        <p className="font-semibold">{title}</p>
        {children && <p className="mt-0.5 max-w-prose text-ink-muted">{children}</p>}
      </div>
    </div>
  )
}
