import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Meter } from '@/components/ui/meter'
import { Signal } from '@/components/ui/signal'
import { cn } from '@/lib/cn'
import { describeError } from '@/lib/errors'
import { formatCount, formatMs, formatUsd } from '@/lib/format'
import { navigate } from '@/lib/router'
import { useCancelRun } from './api'
import { evalsPath } from './params'
import { describeStatus } from './scores'
import type { RunSummary } from './types'

const day = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
/** Dec 26, 14:03, local time */
export const formatDay = (ms: number) => day.format(ms)

function Fact({ label, value, meter }: { label: string; value: ReactNode; meter?: ReactNode }) {
  return (
    <div className="@2xl:min-w-24">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="font-semibold">
        {value}
        {meter && <div className="mt-1.5">{meter}</div>}
      </dd>
    </div>
  )
}

/** Which run the page shows, how it ended and how far it is. */
export function RunHeader({ run, before }: { run: RunSummary; before: RunSummary | undefined }) {
  const cancel = useCancelRun()
  const { state, label, detail } = describeStatus(run)
  const running = run.status === 'running'
  const requests = `${formatCount(run.done)} of ${formatCount(run.total)}`
  const spent = `${formatUsd(run.spent_usd)} of ${formatUsd(run.budget_usd)}`

  return (
    <section aria-label="Run shown" className="@container mb-4 rounded-surface bg-surface">
     <div className={cn('grid gap-3 px-5 py-3.5 max-sm:px-4', !running && '@4xl:grid-cols-[minmax(0,1fr)_auto] @4xl:items-center')}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 className="text-lg font-semibold">Run of {formatDay(run.created_at)}</h2>
          <span role="status">
            <Signal state={state}>{label}</Signal>
          </span>
        </div>
        {running && (
          <Button disabled={cancel.isPending} onClick={() => cancel.mutate(run.id)}>
            {cancel.isPending ? 'Cancelling' : 'Cancel run'}
          </Button>
        )}
      </div>
      {detail && <p className={cn('max-w-prose text-ink-muted', !running && '@4xl:row-start-2')}>{detail}</p>}
      {cancel.error && (
        <p role="alert">
          <Signal state="stop">The run was not cancelled. {describeError(cancel.error).title}.</Signal>
        </p>
      )}
      <dl className={running ? 'grid grid-cols-2 gap-x-6 gap-y-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]' : 'grid grid-cols-2 gap-x-6 gap-y-3 @2xl:flex @4xl:row-span-2'}>
        <Fact
          label="Requests"
          value={requests}
          meter={running && <Meter label="Requests done" value={run.done} max={run.total} valueText={`${requests} requests`} />}
        />
        <Fact
          label="Spent of the limit"
          value={spent}
          meter={running && <Meter label="Spent" value={run.spent_usd} max={run.budget_usd} valueText={`${spent} spent`} />}
        />
        <Fact label="Repeats per case" value={run.repeats} />
        {run.finished_at !== null && <Fact label="Took" value={formatMs(run.finished_at - run.created_at)} />}
      </dl>
      {before && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-2 @4xl:col-span-full">
          <p>
            Compared with the run of {formatDay(before.created_at)}. It counts as a change only if the two intervals do
            not overlap.
          </p>
          <Button size="sm" variant="quiet" className="-ml-2.5 sm:ml-0" onClick={() => navigate(evalsPath({ compare: null }))}>
            Stop comparing
          </Button>
        </div>
      )}
     </div>
    </section>
  )
}
