import { type VariantProps, cva } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/cn'

const button = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap ' +
    'transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-action text-on-action enabled:hover:bg-action-hover',
        secondary: 'bg-ink/8 text-ink enabled:hover:bg-ink/12',
        quiet: 'text-ink enabled:hover:bg-ink/8 enabled:active:bg-ink/12',
      },
      size: {
        md: 'h-(--control-height) px-4.5 text-base',
        sm: 'h-(--control-height-sm) px-3.5 text-sm',
        icon: 'size-(--control-height)',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
)

type ButtonProps = ComponentProps<'button'> & VariantProps<typeof button>

/** One `primary` per view at most. `size="icon"` needs an `aria-label`. */
export function Button({ variant, size, className, type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={cn(button({ variant, size }), className)} {...props} />
}
