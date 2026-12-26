import { Tabs as Radix } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/cn'

/** Switches between views of the same thing. Pages are links in the menu, not tabs. */
export const Tabs = Radix.Root

/** Needs an `aria-label`. */
export function TabsList({ className, ...props }: ComponentProps<typeof Radix.List>) {
  return <Radix.List className={cn('flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-full bg-ink/8 p-1', className)} {...props} />
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof Radix.Trigger>) {
  return (
    <Radix.Trigger
      className={cn(
        'h-(--control-height) shrink-0 rounded-full px-4 text-base text-ink-muted hover:text-ink',
        'focus-visible:-outline-offset-2 data-[state=active]:bg-selected data-[state=active]:font-semibold data-[state=active]:text-ink data-[state=active]:shadow-popover',
        className,
      )}
      {...props}
    />
  )
}

export function TabsContent({ className, ...props }: ComponentProps<typeof Radix.Content>) {
  return <Radix.Content className={cn('pt-4', className)} {...props} />
}
