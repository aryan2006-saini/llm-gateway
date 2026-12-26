import { X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { type ReactNode, useRef } from 'react'
import { cn } from '@/lib/cn'
import { Button } from './button'

interface SheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  className?: string
}

/** Details of one thing, over the page. A card at the right, set in from the edges; on phones from below, over nearly the whole screen. */
export function Sheet({ open, onOpenChange, title, description, children, className }: SheetProps) {
  // Radix returns focus to its own Trigger. Sheets open from table rows, so remember who asked.
  const opener = useRef<Element | null>(null)
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        {/* Not Dialog.Overlay: its scroll lock injects a <style> that the CSP refuses. */}
        <div data-scroll-lock className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Content
          {...(description ? {} : { 'aria-describedby': undefined })}
          onOpenAutoFocus={() => {
            opener.current = document.activeElement
          }}
          onCloseAutoFocus={() => {
            const target = opener.current?.isConnected ? opener.current : document.getElementById('main')
            if (target instanceof HTMLElement) target.focus()
          }}
          className={cn(
            'sheet fixed z-50 flex flex-col overflow-clip bg-surface shadow-sheet focus:outline-none',
            // The strip of page left above it can be tapped to close, like the scrim at the side.
            'inset-x-0 top-[max(2rem,calc(env(safe-area-inset-top)+0.5rem))] bottom-0 rounded-t-overlay',
            'sm:inset-y-3 sm:right-[max(0.75rem,env(safe-area-inset-right))] sm:left-auto sm:w-[30rem] sm:max-w-[calc(100vw-3rem)] sm:rounded-overlay 2xl:w-[34rem]',
            className,
          )}
        >
          <header className="flex shrink-0 items-start gap-3 border-b py-3 pr-[max(0.75rem,env(safe-area-inset-right))] pl-5 max-sm:pl-4 sm:pt-[max(0.75rem,env(safe-area-inset-top))] short:py-1.5">
            <div className="min-w-0 flex-1 py-1.5 break-words">
              <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
              {description && (
                <Dialog.Description className="mt-0.5 text-sm text-ink-muted">{description}</Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <Button variant="quiet" size="icon" aria-label="Close">
                <X />
              </Button>
            </Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1.25rem,env(safe-area-inset-bottom))] max-sm:px-4">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
