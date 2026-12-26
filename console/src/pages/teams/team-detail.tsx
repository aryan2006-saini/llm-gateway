import type { ReactNode } from 'react'
import { type Column, DataTable } from '@/components/ui/data-table'
import { Signal } from '@/components/ui/signal'
import { describeErrorCode } from '@/lib/errors'
import { formatClock, formatCount, formatShare, formatUsd } from '@/lib/format'
import { describeWindow } from '@/lib/log-window'
import { Link } from '@/lib/router'
import { requestSignal } from '@/lib/signals'
import type { RequestRow } from '@/lib/types'
import { formatDay } from './budget'
import type { TeamRow } from './team-list'

const LATEST = 10

const COLUMNS: Column<RequestRow>[] = [
  { id: 'at', header: 'Time', cell: (row) => formatClock(row.at) },
  {
    id: 'result',
    header: 'Result',
    cell: (row) => {
      const { state, label } = requestSignal(row)
      return <Signal state={state}>{row.error_code ? describeErrorCode(row.error_code).title : label}</Signal>
    },
    className: 'whitespace-normal',
  },
  { id: 'model', header: 'Model', cell: (row) => row.model },
  { id: 'cost', header: 'Cost', cell: (row) => formatUsd(row.cost_usd), align: 'end' },
]

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-t pt-4">
      <h3 className="mb-2 font-semibold">{title}</h3>
      {children}
    </section>
  )
}

/** What the figures in the list mean for this team. */
function outlook({ team, projection }: TeamRow): string {
  const { usage, limits } = team
  const budget = formatUsd(limits.monthly_budget_usd)
  if (!usage) return `What is spent is unknown while Redis is unavailable. The budget is ${budget} a month.`
  if (usage.remaining_usd <= 0) return `The budget of ${budget} is used up. Every request is refused until next month or until the budget is raised.`
  if (!projection) return 'It is too early in the month, or too little is spent, to say where spending is heading.'
  const pace = `At this month\u2019s average pace, spending`
  if (projection.runsOutAt) {
    return `${pace} passes the budget of ${budget} about ${formatDay(projection.runsOutAt)}. After that every request is refused until next month.`
  }
  return `${pace} reaches ${formatUsd(projection.usd)} by the end of the month, ${formatShare(projection.usd / limits.monthly_budget_usd)} of the budget.`
}

/** What the list has no room for. Shown beside it on wide screens and in a sheet otherwise. */
export function TeamDetail({ row, log }: { row: TeamRow; log: RequestRow[] | undefined }) {
  const { team, refusals } = row
  const latest = log?.filter((entry) => entry.team === team.name).slice(-LATEST).reverse()
  return (
    <div className="grid gap-5">
      <p className="max-w-prose">{outlook(row)}</p>

      <Section title="Why requests were refused">
        {!refusals && <p className="text-ink-muted">Unknown while the request log cannot be read.</p>}
        {refusals?.length === 0 && <p className="text-ink-muted">None were, in {describeWindow(log ?? [])}.</p>}
        {refusals && refusals.length > 0 && (
          <ul className="grid gap-3">
            {refusals.map(({ code, count, lastAt }) => {
              const { title, detail } = describeErrorCode(code)
              return (
                <li key={code}>
                  <div className="flex flex-wrap justify-between gap-x-3">
                    <span>{title}</span>
                    <span>{formatCount(count)}, last at {formatClock(lastAt)}</span>
                  </div>
                  <p className="text-sm text-ink-muted">{detail}</p>
                </li>
              )
            })}
          </ul>
        )}
      </Section>

      <Section title="Latest requests">
        {latest ? (
          <DataTable
            className="-mx-5 max-sm:-mx-4"
            label={`Latest requests of ${team.name}`}
            columns={COLUMNS}
            rows={latest}
            rowKey={(entry) => entry.cursor_id}
            empty={<p className="px-4 py-3 text-ink-muted">None in {describeWindow(log ?? [])}.</p>}
          />
        ) : (
          <p className="text-ink-muted">The request log cannot be read right now.</p>
        )}
        <Link
          to={`/requests?team=${encodeURIComponent(team.name)}`}
          className="mt-2 inline-flex min-h-(--control-height) items-center underline underline-offset-2"
        >
          Show all requests of {team.name}
        </Link>
      </Section>
    </div>
  )
}
