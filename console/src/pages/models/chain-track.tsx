import type { CSSProperties } from 'react'
import { Lamp } from '@/components/ui/signal'
import type { Chain, Stop } from '@/lib/chain'
import { cn } from '@/lib/cn'
import { formatCount, formatMs, formatTokens, formatUsd } from '@/lib/format'
import { OUTCOME_SIGNAL, type SignalState } from '@/lib/signals'
import type { Outcome, Provider, Target } from '@/lib/types'
import { NO_STATS, type TargetStats, targetKey } from './stats'

const price = (input: number, output: number) =>
  input === 0 && output === 0 ? 'Free' : `${formatUsd(input)} in, ${formatUsd(output)} out`

function Prices({ target }: { target: Target }) {
  const long = target.long_prompt
  return (
    <div className="mt-1 text-sm text-ink-muted">
      <p>{price(target.input_usd_per_mtok, target.output_usd_per_mtok)}</p>
      {long && (
        <p>
          {price(long.input_usd_per_mtok, long.output_usd_per_mtok)} above {formatTokens(long.above_tokens)} tokens
        </p>
      )}
    </div>
  )
}

const OUTCOMES: { outcome: Outcome; word: string }[] = [
  { outcome: 'ok', word: 'answered' },
  { outcome: 'rate_limited', word: 'rate limited' },
  { outcome: 'error', word: 'failed' },
  { outcome: 'timeout', word: 'timed out' },
  { outcome: 'circuit_open', word: 'skipped' },
]

const FILL: Record<SignalState, string> = {
  clear: 'bg-signal-clear', caution: 'bg-signal-caution', stop: 'bg-signal-stop', off: 'bg-track',
}

/** How the recent attempts at this stop went: a bar of shares, and the same in figures. */
function Recent({ stats }: { stats: TargetStats | null }) {
  if (!stats) return <p className="text-sm text-ink-muted">Recent attempts unknown</p>
  if (stats.attempts === 0) return <p className="text-sm text-ink-muted">No recent attempts</p>
  const seen = OUTCOMES.filter(({ outcome }) => stats.outcomes[outcome] > 0)
  return (
    <div className="grid content-start gap-1.5 text-sm">
      <div aria-hidden className="flex h-2 max-w-64 gap-px overflow-hidden rounded-full">
        {seen.map(({ outcome }) => (
          <span key={outcome} className={cn('min-w-1', FILL[OUTCOME_SIGNAL[outcome].state])} style={{ flexGrow: stats.outcomes[outcome] }} />
        ))}
      </div>
      <p>{seen.map(({ outcome, word }) => `${formatCount(stats.outcomes[outcome])} ${word}`).join(', ')}</p>
      {stats.medianMs !== null && <p className="text-ink-muted">{formatMs(stats.medianMs)} median answer</p>}
    </div>
  )
}

interface StopProps {
  stop: Stop
  /** Shown when it differs from the provider's name. */
  type: string | undefined
  stats: TargetStats | null
  /** Whether a request passes over the rail before and after this stop on its way to the next target. */
  reached: boolean
  passed: boolean
  last: boolean
  across: boolean
}

/** The rail runs down the left, or across the top where the chain has the width for it. */
function StopOnTrack({ stop, type, stats, reached, passed, last, across }: StopProps) {
  const { target, role, signal, note } = stop
  const lit = role === 'next' || role === 'trial'
  const rail = (travelled: boolean) => cn('absolute', travelled ? 'bg-accent' : 'bg-track')
  return (
    <li className={cn('relative pb-7 pl-10 last:pb-0', across && '@4xl:pt-10 @4xl:pr-8 @4xl:pb-0 @4xl:pl-0')}>
      {!last && (
        <span aria-hidden className={cn(rail(passed), 'top-3 -bottom-3 left-3 w-1', across && '@4xl:top-3 @4xl:right-0 @4xl:bottom-auto @4xl:left-0 @4xl:h-1 @4xl:w-auto')} />
      )}
      {lit && reached && across && <span aria-hidden className={cn(rail(true), 'hidden @4xl:top-3 @4xl:left-0 @4xl:block @4xl:h-1 @4xl:w-3')} />}
      <span
        className={cn(
          'absolute top-0 left-0 grid size-7 place-items-center rounded-full border bg-surface',
          lit ? 'border-3 border-accent' : 'border-rule-strong',
        )}
      >
        <Lamp state={signal.state} />
      </span>
      <p className={cn('pt-1', !across && 'min-h-7', lit ? 'font-semibold' : 'text-ink-muted')}>{note}</p>
      <div className={cn('mt-1 grid gap-x-8 gap-y-3 @md:grid-cols-2', across && '@4xl:grid-cols-1')}>
        <div className="min-w-0">
          <p className="text-lg font-semibold break-words">
            {target.provider}
            {type && <span className="ml-2 text-sm font-normal text-ink-muted">{type}</span>}
          </p>
          <p className="break-words">{target.model}</p>
          <Prices target={target} />
          <p className="sr-only">{signal.label}</p>
        </div>
        <Recent stats={stats} />
      </div>
    </li>
  )
}

interface ChainTrackProps {
  chain: Chain
  providers: readonly Provider[]
  /** Null while the request log cannot be read. */
  stats: Map<string, TargetStats> | null
}

/** Beyond this many stops a horizontal track would squeeze or scroll. */
const MOST_ACROSS = 4

/** The targets behind one model name, in the order they are tried. */
export function ChainTrack({ chain, providers, stats }: ChainTrackProps) {
  const next = chain.next ?? -1
  const across = chain.stops.length <= MOST_ACROSS
  return (
    <div className="@container">
      <ol
        style={{ '--stops': chain.stops.length } as CSSProperties}
        className={cn('grid', across && '@4xl:grid-cols-[repeat(var(--stops),minmax(0,1fr))]')}
      >
        {chain.stops.map((stop, index) => {
          const { provider, model } = stop.target
          const type = providers.find((candidate) => candidate.name === provider)?.type
          return (
            <StopOnTrack
              key={`${provider}/${model}/${index}`}
              stop={stop}
              type={type === provider ? undefined : type}
              stats={stats && (stats.get(targetKey(chain.alias, provider, model)) ?? NO_STATS)}
              reached={index <= next}
              passed={index < next}
              last={index === chain.stops.length - 1}
              across={across}
            />
          )
        })}
      </ol>
    </div>
  )
}
