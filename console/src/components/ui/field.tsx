import { ChevronDown } from 'lucide-react'
import { type ComponentProps, type ReactNode, useId } from 'react'
import { cn } from '@/lib/cn'
import { Signal } from './signal'

interface FieldProps {
  label: string
  /** Keeps the label for screen readers only. Use it when the context already names the field. */
  hideLabel?: boolean
  hint?: ReactNode
  error?: ReactNode
}

const control =
  'w-full rounded-control border border-(--field-border) bg-(--field-bg) text-base text-ink ' +
  'placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-signal-stop ' +
  'pointer-coarse:text-lg'

/** Label, control, hint and error, wired together for assistive technology. */
function useField({ label, hideLabel, hint, error }: FieldProps, givenId?: string) {
  const ownId = useId()
  const id = givenId ?? ownId
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const describedBy = [hint && hintId, error && errorId].filter(Boolean).join(' ')
  return {
    controlProps: {
      id,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': describedBy || undefined,
    },
    wrap: (children: ReactNode, className?: string) => (
      <div className={cn('grid content-start gap-1.5', className)}>
        <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-sm font-semibold'}>
          {label}
        </label>
        {children}
        {hint && (
          <p id={hintId} className="text-sm text-ink-muted">
            {hint}
          </p>
        )}
        <div id={errorId} role="alert" className="text-sm empty:hidden">
          {error && <Signal state="stop">{error}</Signal>}
        </div>
      </div>
    ),
  }
}

type InputProps = Omit<ComponentProps<'input'>, 'children'> & FieldProps

/** `className` goes to the wrapper, which decides the width. */
export function Input({ label, hideLabel, hint, error, className, id, ...props }: InputProps) {
  const field = useField({ label, hideLabel, hint, error }, id)
  return field.wrap(
    <input {...props} {...field.controlProps} className={cn(control, 'h-(--control-height) px-3')} />,
    className,
  )
}

type TextareaProps = Omit<ComponentProps<'textarea'>, 'children'> & FieldProps

export function Textarea({ label, hideLabel, hint, error, className, id, rows = 4, ...props }: TextareaProps) {
  const field = useField({ label, hideLabel, hint, error }, id)
  return field.wrap(
    <textarea {...props} {...field.controlProps} rows={rows} className={cn(control, 'resize-y px-3 py-2')} />,
    className,
  )
}

interface SelectProps extends FieldProps, Omit<ComponentProps<'select'>, 'onChange' | 'value'> {
  value: string
  onValueChange: (value: string) => void
  options: readonly { value: string; label: string }[]
}

/**
 * The browser's own select: it brings the right picker on phones and full keyboard support,
 * and unlike Radix Select it injects no <style>, which the CSP would refuse.
 */
export function Select({
  label, hideLabel, hint, error, className, id, onValueChange, options, ...props
}: SelectProps) {
  const field = useField({ label, hideLabel, hint, error }, id)
  return field.wrap(
    <div className="relative">
      <select
        {...props}
        {...field.controlProps}
        onChange={(event) => onValueChange(event.target.value)}
        className={cn(control, 'h-(--control-height) appearance-none truncate pr-9 pl-3')}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2" />
    </div>,
    className,
  )
}
