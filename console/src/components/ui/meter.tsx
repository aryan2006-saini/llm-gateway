import { cn } from '@/lib/cn'
import type { SignalState } from '@/lib/signals'

interface MeterProps {
  /** Names what is measured, for screen readers. */
  label: string
  value: number
  max: number
  /** The reading in words, such as "$3.20 of $5.00 spent". */
  valueText: string
  /** Colours the fill when the level is a state. Leave it out for a normal level. */
  state?: Extract<SignalState, 'caution' | 'stop'>
  className?: string
}

const percent = (part: number, whole: number) =>
  whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0

const semantics = ({ label, value, max, valueText }: MeterProps) => ({
  role: 'meter',
  'aria-label': label,
  'aria-valuemin': 0,
  'aria-valuemax': max,
  'aria-valuenow': Math.min(Math.max(value, 0), max),
  'aria-valuetext': valueText,
})

/** How full something is. Put the reading next to it as text: the bar alone is not enough. */
export function Meter(props: MeterProps) {
  const { value, max, state, className } = props
  return (
    <div {...semantics(props)} className={cn('h-2 overflow-hidden rounded-full bg-(--meter-groove)', className)}>
      <div
        className={cn(
          'h-full rounded-full bg-(--meter-fill)',
          state === 'caution' && 'bg-signal-caution',
          state === 'stop' && 'bg-signal-stop',
        )}
        style={{ width: `${percent(value, max)}%` }}
      />
    </div>
  )
}

interface RingProps extends MeterProps {
  /** Drawn paler after `value`: money held for requests that are still running. */
  held?: number
  /** A tick on the ring, on the same scale as `value`. */
  mark?: number | null
  /** The reading, in the middle. */
  children: string
}

const SIZE = 88
const STROKE = 12
const RADIUS = (SIZE - STROKE) / 2

/** A Meter in the round, for the one level that matters most about a thing. */
export function Ring(props: RingProps) {
  const { value, max, held = 0, mark, state, className, children } = props
  const filled = percent(value, max)
  const upToHeld = percent(value + held, max)
  const color = state === 'stop' ? 'stroke-signal-stop' : state === 'caution' ? 'stroke-signal-caution' : 'stroke-(--meter-fill)'
  const arc = (share: number) => ({ cx: SIZE / 2, cy: SIZE / 2, r: RADIUS, pathLength: 100, strokeDasharray: `${share} 100`, strokeWidth: STROKE })
  return (
    <div {...semantics(props)} className={cn('relative grid size-22 shrink-0 place-items-center', className)}>
      <svg aria-hidden viewBox={`0 0 ${SIZE} ${SIZE}`} className="absolute inset-0 -rotate-90 fill-none">
        <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} strokeWidth={STROKE} className="stroke-(--meter-groove)" />
        {held > 0 && <circle {...arc(upToHeld)} className={color} opacity={0.4} />}
        {filled > 0 && <circle {...arc(filled)} className={color} strokeLinecap={filled < 99 ? 'round' : 'butt'} />}
        {mark != null && (
          <path d={`M${SIZE - STROKE - 2} ${SIZE / 2}h${STROKE + 2}`} className="stroke-ink" strokeWidth="2.5" transform={`rotate(${percent(mark, max) * 3.6} ${SIZE / 2} ${SIZE / 2})`} />
        )}
      </svg>
      <span aria-hidden className="text-lg font-bold">{children}</span>
    </div>
  )
}
