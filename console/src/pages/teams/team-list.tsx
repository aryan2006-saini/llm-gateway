import type { ReactNode } from 'react'
import { Signal } from '@/components/ui/signal'
import { LineMarker } from '@/components/ui/team-chip'
import { cn } from '@/lib/cn'
import { describeErrorCode } from '@/lib/errors'
import { formatCount } from '@/lib/format'
import { useTeamColor } from '@/lib/team-color'
import type { Team } from '@/lib/types'
import { Buckets } from './buckets'
import { Budget } from './budget'
import { type Projection, type Refusals, teamSignal } from './usage'

export interface TeamRow {
  team: Team
  projection: Projection | null
  /** Null while the request log cannot be read. */
  refusals: Refusals[] | null
}

const describeRefusals = (refusals: Refusals[] | null) =>
  !refusals ? 'Unknown'
  : refusals.length === 0 ? 'None'
  : refusals.map(({ code, count }) => `${formatCount(count)} ${describeErrorCode(code).title.toLowerCase()}`).join(', ')

function Fact({ label, quiet, children }: { label: string; quiet: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-ink-muted">{label}</dt>
      <dd className={cn('min-w-0 break-words', quiet && 'text-ink-muted')}>{children}</dd>
    </div>
  )
}

interface TeamListProps {
  rows: readonly TeamRow[]
  selected: string | undefined
  onSelect: (team: string) => void
}

/**
 * Every fact at every width. The list measures itself: stacked when narrow, then budget and
 * per-minute limits side by side, then a column for the rest.
 */
export function TeamList({ rows, selected, onSelect }: TeamListProps) {
  const lineOf = useTeamColor()
  return (
    <ul aria-label="Teams" className="@container">
      {rows.map(({ team, projection, refusals }) => {
        const { state, label } = teamSignal(team)
        const current = team.name === selected
        return (
          <li
            key={team.name}
            className={cn(
              'relative grid gap-x-8 gap-y-3 border-t px-5 py-4 max-sm:px-4 hover:bg-surface-hover',
              '@2xl:gap-y-2 @2xl:py-3 @2xl:grid-cols-[minmax(9rem,1fr)_minmax(0,2fr)_minmax(12.5rem,1.2fr)]',
              '@5xl:grid-cols-[minmax(10rem,1fr)_minmax(0,2.2fr)_minmax(12.5rem,1fr)_minmax(12rem,1fr)]',
              current && 'bg-surface-selected hover:bg-surface-selected',
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 @2xl:grid @2xl:content-start @2xl:justify-start">
              <h3 className="min-w-0 text-lg font-semibold">
                {/* The button covers the row, so the whole row can be pressed. */}
                <button
                  type="button"
                  aria-current={current || undefined}
                  className="max-w-full text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-(--focus)"
                  onClick={() => onSelect(team.name)}
                >
                  {/* Not a TeamChip: here a long name wraps instead of being cut. */}
                  <span className="flex gap-2">
                    <span className="flex h-[1lh] items-center"><LineMarker line={lineOf(team.name)} /></span>
                    <span className="min-w-0 [overflow-wrap:anywhere]">{team.name}</span>
                  </span>
                </button>
              </h3>
              <Signal state={state}>{label}</Signal>
            </div>
            <Budget team={team} projection={projection} />
            <div className="grid content-start gap-x-6 gap-y-3 text-sm @sm:grid-cols-2 @2xl:grid-cols-1">
              <Buckets team={team} />
            </div>
            <dl className="flex flex-wrap content-start gap-x-8 gap-y-1 text-sm @2xl:col-span-2 @2xl:col-start-2 @5xl:col-span-1 @5xl:col-start-4 @5xl:grid">
              <Fact label="Models" quiet={team.models.length === 0}>{team.models.join(', ') || 'None'}</Fact>
              <Fact label="Refused" quiet={!refusals?.length}>{describeRefusals(refusals)}</Fact>
            </dl>
          </li>
        )
      })}
    </ul>
  )
}
