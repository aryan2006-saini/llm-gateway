import { Button } from '@/components/ui/button'
import { Signal } from '@/components/ui/signal'
import { formatCount, formatUsd } from '@/lib/format'
import { navigate } from '@/lib/router'
import { evalsPath } from './params'
import { formatDay } from './run-header'
import { describeStatus, joinNames, shortNames } from './scores'
import type { RunSummary, Suite } from './types'

interface HistoryProps {
  runs: readonly RunSummary[]
  suites: readonly Suite[]
  shown: string
  compared: string | undefined
}

/** Earlier runs: one to show, one to hold against it. */
export function History({ runs, suites, shown, compared }: HistoryProps) {
  const titleOf = (id: string) => suites.find((suite) => suite.id === id)?.title ?? id
  return (
    <ul className="@container">
      {runs.map((run) => {
        const { state, label } = describeStatus(run)
        const name = formatDay(run.created_at)
        const isShown = run.id === shown
        const isCompared = run.id === compared
        return (
          <li
            key={run.id}
            aria-current={isShown || undefined}
            className="grid gap-x-6 gap-y-2 border-t px-5 max-sm:px-4 py-3 aria-[current]:bg-surface-selected @3xl:grid-cols-[11rem_minmax(0,1fr)_10rem_13rem] @3xl:items-center"
          >
            <div>
              <p className="font-semibold">{name}</p>
              <Signal state={state} className="text-sm">{label}</Signal>
            </div>
            <div className="min-w-0 text-sm">
              <p>{joinNames(run.suites.map(titleOf))}</p>
              <p className="break-words text-ink-muted">{joinNames(run.candidates.map(shortNames(run.candidates)))}</p>
            </div>
            <p className="text-sm">
              {formatCount(run.done)} of {formatCount(run.total)} requests
              <span className="block text-ink-muted">
                {formatUsd(run.spent_usd)} spent, {run.repeats} {run.repeats === 1 ? 'repeat' : 'repeats'}
              </span>
            </p>
            <div className="flex items-center gap-2 @3xl:justify-end">
              {isShown ? (
                <p className="text-sm text-ink-muted">Shown now</p>
              ) : (
                <>
                  <Button
                    size="sm"
                    aria-label={`Show the run of ${name}`}
                    onClick={() =>
                      navigate(evalsPath({ run: run.id, view: null, case: null, ...(isCompared ? { compare: null } : {}) }))}
                  >
                    Show
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    aria-label={isCompared ? `Stop comparing with the run of ${name}` : `Compare with the run of ${name}`}
                    onClick={() => navigate(evalsPath(isCompared ? { compare: null } : { run: shown, compare: run.id, view: null }))}
                  >
                    {isCompared ? 'Stop comparing' : 'Compare'}
                  </Button>
                </>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
