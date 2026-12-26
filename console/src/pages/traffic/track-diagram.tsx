import { type ReactNode, useCallback, useId, useMemo } from 'react'
import { Lamp, Signal } from '@/components/ui/signal'
import { cn } from '@/lib/cn'
import { formatCount } from '@/lib/format'
import { CIRCUIT_SIGNAL } from '@/lib/signals'
import { useTeamColor } from '@/lib/team-color'
import type { Provider, RequestRow } from '@/lib/types'
import { type Flow, type Focus, type Network, hasFocus, journeyOf } from '@/lib/journeys'
import { ALL, layoutTrack, onQuiet, wayOf } from './layout'
import { type Lit, type Weight, litTrack } from './load'
import type { ProviderTally, TeamTally } from './tally'
import { Trains } from './trains'

export interface DiagramProps {
  network: Network
  flows: readonly Flow[]
  rows: readonly RequestRow[]
  now: number
  providers: ReadonlyMap<string, Provider>
  teamTally: ReadonlyMap<string, TeamTally>
  modelTally: ReadonlyMap<string, number>
  providerTally: ReadonlyMap<string, ProviderTally>
  /** What is highlighted now, and what is selected. */
  focus: Focus
  selected: Focus
  onPreview: (focus: Focus | null) => void
  onToggle: (kind: keyof Focus, name: string) => void
}

/** Line widths for the three weights, as a part of the distance between lanes. */
const WIDTHS = [0, 0.3, 0.5, 0.75]
export const strokeOf = (weight: Weight, gap: number) => (weight === 0 ? 0 : Math.max(1.5 + weight * 0.4, WIDTHS[weight]! * gap))

/** Teams, models and providers as a railway panel. The lamp and the lines are decoration for the labels. */
export function TrackDiagram({ width, minHeight, ...props }: DiagramProps & { width: number; minHeight: number }) {
  const { network, flows, rows, now, providers, teamTally, modelTally, providerTally, focus, selected, onPreview, onToggle } = props
  const lineOf = useTeamColor()
  const frame = useId()
  const layout = useMemo(() => layoutTrack(network, width, minHeight), [network, width, minHeight])
  // Thin lines first, so that a busy line stays whole where it crosses.
  const lit = useMemo(() => litTrack(layout, flows, focus).sort((a, b) => a.weight - b.weight), [layout, flows, focus])
  const wayOfRow = useCallback(
    (row: RequestRow) => {
      try {
        return wayOf(layout.trace(journeyOf(row)))
      } catch {
        return null // A route that appeared with this very request. The next layout has it.
      }
    },
    [layout],
  )
  const focused = hasFocus(focus)
  // Something without traffic shows where it could go instead.
  const showQuiet = focused && !lit.some((track) => track.focused > 0)
  const { teams, aliases, providers: stations, spacing } = layout
  const label = { onPreview, onToggle, selected }

  const draw = ({ key, d, strand, weight, focused: inside, siding }: Lit) => {
    const line = strand === ALL ? null : lineOf(strand)
    const gap = strand === ALL || key.startsWith('["lane"') ? spacing.providers : spacing.teams
    const stroke = siding ? 2.5 : strokeOf(focused && inside > 0 ? inside : weight, gap)
    const cased = line?.pattern === 'cased'
    return (
      <g key={key} className="fill-none" strokeLinecap="round">
        <path d={d} stroke={line?.color ?? 'var(--ink)'} strokeWidth={cased ? Math.max(3.4, stroke) : stroke} />
        {cased && <path d={d} stroke="var(--surface)" strokeWidth={Math.max(1.2, stroke - 3)} />}
      </g>
    )
  }

  return (
    <div className="relative" style={{ width, height: layout.height }}>
      <svg width={width} height={layout.height} aria-hidden className="absolute inset-0 overflow-visible">
        <g className="fill-none stroke-track" strokeWidth={Math.min(2, spacing.teams / 3)}>
          {layout.quiet.map((track) => (
            <path key={track.key} d={track.d} className={showQuiet && onQuiet(track, focus) ? 'stroke-rule-strong' : undefined} />
          ))}
        </g>
        {/* Lines begin at the buffer, not with a round end that sticks out before it. */}
        <clipPath id={frame}><rect width={width} height={layout.height} /></clipPath>
        {/* One group, so that overlapping ends do not add up to darker dots. */}
        <g opacity={0.2} clipPath={`url(#${frame})`}>{lit.filter((track) => focused && track.focused === 0).map(draw)}</g>
        <g clipPath={`url(#${frame})`}>{lit.filter((track) => !focused || track.focused > 0).map(draw)}</g>
        <g className="stroke-ink" strokeWidth={2.5}>
          {teams.map(({ name, y }) => <path key={name} d={`M0 ${y - 6}V${y + 6}`} />)}
          {teams.map(({ name, y }) =>
            teamTally.get(name)?.refused ? <path key={name} d={`M${layout.sidingX} ${y + 8}v12`} /> : null,
          )}
        </g>
        <Trains rows={rows} now={now} wayOf={wayOfRow} />
        <g className="fill-surface stroke-ink" strokeWidth={2}>
          {aliases.map(({ name, top, bottom }) => (
            <rect key={name} x={layout.aliasX - 6} y={top - 8} width={12} height={bottom - top + 16} rx={6} />
          ))}
          {stations.map(({ name, top, bottom }) => (
            <g key={name}>
              <path d={`M${layout.signalX} ${top - 14}V${bottom + 7}`} />
              <rect x={layout.platformX - 5} y={top - 9} width={10} height={bottom - top + 18} rx={2} className="fill-ink" />
            </g>
          ))}
        </g>
      </svg>

      {teams.map(({ name, y }) => {
        const tally = teamTally.get(name)
        return (
          <div key={name} className="absolute left-0" style={{ top: y - 31, width: layout.teamWidth - 12 }}>
            <Pick kind="team" name={name} {...label} count={tally?.requests ?? 0} className="max-w-full" />
            {tally && tally.refused > 0 && (
              <span aria-hidden className="absolute text-xs whitespace-nowrap" style={{ left: layout.sidingX + 6, top: 37 }}>
                {formatCount(tally.refused)} refused
              </span>
            )}
          </div>
        )
      })}
      {aliases.map(({ name, top }) => (
        <div
          key={name}
          className="absolute flex justify-center"
          style={{ left: layout.aliasX - layout.aliasLabelWidth / 2, width: layout.aliasLabelWidth, top: top - 34 }}
        >
          <Pick kind="model" name={name} {...label} count={modelTally.get(name) ?? 0} className="max-w-full" />
        </div>
      ))}
      {stations.map(({ name, y, top }) => {
        const provider = providers.get(name)
        return (
          <div key={name}>
            <span className="absolute" style={{ left: layout.signalX - 9, top: top - 32 }}>
              <Lamp state={provider ? CIRCUIT_SIGNAL[provider.circuit].state : 'off'} className="size-4.5" />
            </span>
            <div
              className="absolute -translate-y-1/2"
              style={{ left: layout.platformX + 8, top: y, width: width - layout.platformX - 8 }}
            >
              <Pick kind="provider" name={name} {...label} className="max-w-full" />
              <StationText provider={provider} tally={providerTally.get(name)} className="px-1.5 text-xs" />
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function StationText({ provider, tally, withLamp, className }: {
  provider: Provider | undefined
  tally: ProviderTally | undefined
  withLamp?: boolean
  className?: string
}) {
  const circuit = provider && CIRCUIT_SIGNAL[provider.circuit]
  const words = circuit ? `Circuit ${circuit.label.toLowerCase()}` : 'No longer configured'
  const text = provider?.ready === false ? `${words}, no key` : words
  return (
    <div className={className}>
      <p>{withLamp ? <Signal state={circuit?.state ?? 'off'}>{text}</Signal> : text}</p>
      <p className="text-ink-muted">{describeTally(tally)}</p>
    </div>
  )
}

export function describeTally(tally: ProviderTally | undefined): string {
  if (!tally) return 'No requests'
  const { answered, failed, skipped } = tally
  // Non-breaking spaces, so that a narrow label breaks between the figures.
  const part = (count: number, word: string) => (count > 0 ? [`${formatCount(count)}\u00a0${word}`] : [])
  return [...part(answered, 'answered'), ...part(failed, 'failed'), ...part(skipped, 'skipped')].join(', ') || 'No requests'
}

interface PickProps {
  kind: keyof Focus
  name: string
  count?: number
  selected: Focus
  onPreview: (focus: Focus | null) => void
  onToggle: (kind: keyof Focus, name: string) => void
  children?: ReactNode
  className?: string
}

/** The name of a team, model or provider. Pointing at it highlights its routes, pressing it filters. */
export function Pick({ kind, name, count, selected, onPreview, onToggle, children, className }: PickProps) {
  const preview = () => onPreview({ [kind]: name })
  const end = () => onPreview(null)
  return (
    <button
      type="button"
      title={name}
      aria-pressed={selected[kind] === name}
      aria-label={count === undefined ? `${name}, ${kind}` : `${name}, ${kind}, ${count === 1 ? '1 request' : `${formatCount(count)} requests`} in the last minute`}
      onPointerEnter={(event) => event.pointerType === 'mouse' && preview()}
      onPointerLeave={end}
      onFocus={(event) => event.target.matches(':focus-visible') && preview()}
      onBlur={end}
      onClick={() => onToggle(kind, name)}
      className={cn(
        'relative -mx-1.5 inline-flex h-6 items-center gap-2 rounded-control px-1.5 align-top font-semibold hover:bg-ink/8',
        'aria-pressed:bg-action aria-pressed:text-on-action pointer-coarse:after:absolute pointer-coarse:after:-inset-y-2.5 pointer-coarse:after:inset-x-0',
        kind === 'provider' && 'mx-0',
        className,
      )}
    >
      {children}
      <span className="truncate">{name}</span>
      {count !== undefined && (
        <span className={cn('font-normal', selected[kind] !== name && 'text-ink-muted')}>{formatCount(count)}</span>
      )}
    </button>
  )
}

