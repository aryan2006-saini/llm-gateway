import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'

interface DisclosureProps {
  title: string
  /** What is inside, in a few words, so that opening it is a choice. */
  summary?: string
  open?: boolean
  onToggle?: (open: boolean) => void
  children: ReactNode
}

/** Second-rank content, folded away. The browser's own element: keyboard and find-in-page work. */
export function Disclosure({ title, summary, open, onToggle, children }: DisclosureProps) {
  return (
    <details open={open} onToggle={(event) => onToggle?.(event.currentTarget.open)} className="group min-w-0">
      <summary className="flex min-h-(--control-height) cursor-pointer list-none items-center gap-2 rounded-control [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 transition-transform duration-100 group-open:rotate-90" />
        <span className="font-semibold">{title}</span>
        {summary && <span className="min-w-0 truncate text-sm text-ink-muted group-open:hidden">{summary}</span>}
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  )
}
