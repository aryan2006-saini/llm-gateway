import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

const merge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ['marker', 'surface', 'control', 'overlay'],
      shadow: ['popover', 'sheet'],
    },
  },
})

/** Joins class names; a later Tailwind class wins over an earlier one of the same kind. */
export const cn = (...classes: ClassValue[]) => merge(clsx(classes))
