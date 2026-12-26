import { Cloud, Database, type LucideIcon, Router, Smartphone } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import { Lamp } from '@/components/ui/signal'
import { cn } from '@/lib/cn'
import { formatMs, formatUsd } from '@/lib/format'
import { isRefused } from '@/lib/minute'
import { CIRCUIT_SIGNAL } from '@/lib/signals'
import type { GatewayState, RequestRow } from '@/lib/types'
import { type Road, TALL_BELOW, type Tone, roadsOf, spotsOf } from './roads'
import { type Place, type Step, placeOf } from './steps'

/** Size of the map in pixels. Before it is measured, that of a laptop. */
function useSize() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 720, height: 480 })
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element
      if (width > 0) setSize((old) => (old.width === width && old.height === height ? old : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

const ROAD: Record<Tone, string> = {
  idle: 'stroke-(--map-idle)', open: 'stroke-(--place-gateway)', clear: 'stroke-(--place-clear)', stop: 'stroke-(--place-stop)',
}

interface MapProps {
  row: RequestRow
  steps: readonly Step[]
  index: number
  state: GatewayState
  onStep: (index: number) => void
}

/** One request on its way: from the app through the gateway to whoever answered. */
export function RouteMap({ row, steps, index, state, onStep }: MapProps) {
  const [frame, { width, height }] = useSize()
  const tall = width < TALL_BELOW
  // Providers from the configuration, and those that only the log still knows.
  const names = JSON.stringify([...new Set([...state.providers.map(({ name }) => name), ...row.attempts.map(({ provider }) => provider)])])
  const providers = useMemo(() => JSON.parse(names) as string[], [names])
  const spots = useMemo(() => spotsOf(providers, width, height), [providers, width, height])
  const roads = roadsOf(spots, steps, index, tall)
  const here = steps[index]?.place

  return (
    <div ref={frame} className="relative size-full min-h-[27rem]">
      <svg aria-hidden width={width} height={height} className="absolute inset-0 overflow-visible fill-none" strokeLinecap="round">
        {roads.map((road) => <Line key={`${row.id} ${road.to} ${road.tone}`} road={road} />)}
      </svg>
      {roads.map((road) => {
        const time = timeOf(row, steps, index, road.to)
        return time && (
          <span
            key={road.to}
            className={cn('absolute -translate-1/2 rounded-full bg-chip px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap shadow-popover')}
            style={{ left: road.mid.x, top: road.mid.y }}
          >
            {time}
          </span>
        )
      })}
      {spots.map(({ place, x, y }) => {
        const step = steps.findLastIndex((candidate) => candidate.place === place)
        return (
          <PlaceMark
            key={place} {...describe(place, row, steps, index, state)} here={place === here}
            style={{ left: x, top: y, '--room': `${Math.floor(tall && place.startsWith('provider:') ? width / providers.length - 6 : tall ? width / 3 : 150)}px` } as CSSProperties}
            onPress={step < 0 ? undefined : () => onStep(step)}
          />
        )
      })}
    </div>
  )
}

function Line({ road: { d, tone, skipped, order } }: { road: Road }) {
  if (tone === 'idle') return <path d={d} className={ROAD.idle} strokeWidth="4" />
  if (skipped) return <path d={d} className={ROAD[tone]} strokeWidth="5" strokeDasharray="1 11" />
  return (
    <g className="route" style={{ '--turn': order } as CSSProperties}>
      <path d={d} pathLength={1} className="stroke-(--glass-chip)" strokeWidth="16" />
      <path d={d} pathLength={1} className={ROAD[tone]} strokeWidth="9" />
    </g>
  )
}

/** How long the tries at a provider took, up to now. */
function timeOf(row: RequestRow, steps: readonly Step[], index: number, place: Place): string | null {
  const done = row.attempts.filter((attempt, n) =>
    placeOf(attempt.provider) === place && attempt.outcome !== 'circuit_open' && steps.findIndex(({ id }) => id === `attempt ${n}`) <= index)
  return done.length === 0 ? null : done.length > 2 ? formatMs(done.reduce((sum, { ms }) => sum + ms, 0)) : done.map(({ ms }) => formatMs(ms)).join(' + ')
}

interface Description { name: string; text: string; Icon: LucideIcon; color: string; warning?: string }

function describe(place: Place, row: RequestRow, steps: readonly Step[], index: number, state: GatewayState): Description {
  const reached = (id: string) => steps.findIndex((step) => step.id === id) <= index && steps.some((step) => step.id === id)
  if (place === 'app') {
    return { name: `Team ${row.team}`, Icon: Smartphone, color: 'bg-(--place-app)', text: !reached('reply') ? 'Waiting' : row.status === 499 ? 'Left' : row.error_code === 'stream_interrupted' ? 'Got part of it' : `Got ${row.status}` }
  }
  if (place === 'gateway') return { name: 'Gateway', Icon: Router, color: 'bg-(--place-gateway)', text: reached('key') ? 'Key accepted' : 'Checks the key' }
  if (place === 'store') {
    const refused = isRefused(row) && reached('refuse')
    return {
      name: 'Redis', Icon: Database, color: refused ? 'bg-(--place-stop)' : 'bg-(--place-store)',
      text: refused ? (row.error_code === 'budget_exceeded' ? 'No budget left' : 'Said no')
        : reached('settle') ? (row.cost_usd > 0 ? `${formatUsd(row.cost_usd)} charged` : 'Nothing charged')
        : reached('hold') ? 'Budget held' : 'Keeps the budgets',
    }
  }
  const name = place.slice('provider:'.length)
  const visit = steps.slice(0, index + 1).findLast((step) => step.place === place)
  const chain = state.models.find((model) => model.alias === row.model)?.targets.map(({ provider }) => provider) ?? []
  const turn = chain.indexOf(name)
  const provider = state.providers.find((candidate) => candidate.name === name)
  const tries = row.attempts.filter((attempt) => attempt.provider === name)
  return {
    name, Icon: Cloud,
    color: visit?.tone === 'clear' ? 'bg-(--place-clear)' : visit?.tone === 'stop' ? 'bg-(--place-stop)' : visit ? 'bg-(--place-gateway)' : 'bg-(--place-idle)',
    text: visit ? (visit.tone === 'clear' ? 'Answered' : visit.tone === 'stop' ? (tries.every(({ outcome }) => outcome === 'circuit_open') ? 'Skipped' : 'Failed') : 'Was answering')
      : turn < 0 ? `Not for ${row.model}` : turn === 0 ? 'Tried first' : `If ${chain[turn - 1]} fails`,
    warning: provider && provider.circuit !== 'closed' ? `Circuit ${CIRCUIT_SIGNAL[provider.circuit].label.toLowerCase()} now` : undefined,
  }
}

function PlaceMark({ name, text, Icon, color, warning, here, style, onPress }: Description & { here: boolean; style: CSSProperties; onPress: (() => void) | undefined }) {
  const content = (
    <>
      <span className={cn('relative grid size-15 place-items-center rounded-[1.15rem] text-white ring-4 ring-(--glass-chip) transition-transform duration-300', color, here && 'scale-115')}>
        <Icon aria-hidden className="size-6.5" />
        {warning && (
          <span className="absolute -top-2 -right-2 grid size-6 place-items-center rounded-full bg-surface shadow-popover">
            <Lamp state={warning.includes('half') ? 'caution' : 'stop'} />
          </span>
        )}
      </span>
      <span className={cn('max-w-(--room) rounded-[0.7rem] bg-chip px-2 py-0.5 text-center leading-tight', here ? 'mt-3' : 'mt-2')}>
        <span className="block truncate font-semibold">{name}</span>
        <span className="block text-sm text-ink-muted">{text}</span>
        {warning && <span className="block text-xs font-medium">{warning}</span>}
      </span>
    </>
  )
  // The icon's middle is on the road, whatever stands below it.
  const box = 'absolute -mt-7.5 flex w-max -translate-x-1/2 flex-col items-center'
  return onPress
    ? <button type="button" className={cn(box, 'rounded-[1.15rem]')} style={style} onClick={onPress}>{content}</button>
    : <div className={box} style={style}>{content}</div>
}
