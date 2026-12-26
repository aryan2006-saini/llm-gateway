import { Pause, Play, X } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { type Column, DataTable } from '@/components/ui/data-table'
import { Select } from '@/components/ui/field'
import { Panel } from '@/components/ui/panel'
import { Signal } from '@/components/ui/signal'
import { EmptyState, ErrorState, SkeletonRows } from '@/components/ui/states'
import { TeamChip } from '@/components/ui/team-chip'
import { describeErrorCode } from '@/lib/errors'
import { formatClock, formatCount, formatMs, formatTokens, formatUsd } from '@/lib/format'
import { useGatewayState, useRequests } from '@/lib/queries'
import { Link, useSearchParam } from '@/lib/router'
import { hasFailedOver, requestSignal } from '@/lib/signals'
import type { RequestRow } from '@/lib/types'
import { RequestSheet } from './sheet'
import { RESULTS, matches } from './results'
import type { Filters } from '@/lib/filters'

/** Rows in the page at first, and with each press of the button. */
const STEP = 100

function Result({ row }: { row: RequestRow }) {
  const { state, label } = requestSignal(row)
  return (
    <Signal state={state} className="table-list:text-left">
      {label}
      {row.error_code && row.status !== 499 && (
        <span className="ml-2 text-ink-muted table-list:ml-0 table-list:block">{describeErrorCode(row.error_code).title}</span>
      )}
    </Signal>
  )
}

function ServedBy({ row }: { row: RequestRow }) {
  if (!row.provider) return <span className="text-ink-muted">None</span>
  const first = row.attempts[0]?.provider
  return (
    <>
      {row.provider}
      {hasFailedOver(row) && first !== row.provider && <span className="ml-1.5 text-ink-muted">after {first}</span>}
    </>
  )
}

const columns: Column<RequestRow>[] = [
  { id: 'time', header: 'Time', cell: (row) => formatClock(row.at) },
  { id: 'team', header: 'Team', cell: (row) => <TeamChip team={row.team} />, className: 'max-w-44', slot: 'title' },
  { id: 'model', header: 'Model', cell: (row) => row.model },
  { id: 'provider', header: 'Served by', cell: (row) => <ServedBy row={row} />, className: 'whitespace-normal' },
  { id: 'result', header: 'Result', cell: (row) => <Result row={row} />, slot: 'aside', className: 'whitespace-normal' },
  { id: 'latency', header: 'Latency', cell: (row) => formatMs(row.latency_ms), align: 'end' },
  { id: 'tokens', header: 'Tokens', cell: (row) => formatTokens(row.input_tokens + row.output_tokens), align: 'end' },
  { id: 'cost', header: 'Cost', cell: (row) => formatUsd(row.cost_usd), align: 'end' },
]
const rowKey = (row: RequestRow) => row.cursor_id

export function RequestTable({ filters }: { filters: Filters }) {
  const requests = useRequests()
  const teams = useGatewayState().data?.teams
  const [openId, setOpenId] = useSearchParam('request')
  /** The feed as it was when the reader pressed pause. */
  const [held, setHeld] = useState<RequestRow[] | null>(null)
  const [limit, setLimit] = useState(STEP)
  const { team, model, provider, result } = filters

  const live = requests.data?.rows
  const feed = held ?? live
  const found = useMemo(
    () => feed?.filter((row) => matches(row, { team, model, provider, result })).reverse() ?? [],
    [feed, team, model, provider, result],
  )
  const waiting = useMemo(() => {
    if (!held || !live) return 0
    const last = held.at(-1)?.cursor_id
    return live.slice(live.findLastIndex((row) => row.cursor_id === last) + 1).filter((row) => matches(row, { team, model, provider, result })).length
  }, [held, live, team, model, provider, result])
  const shown = useMemo(() => found.slice(0, limit), [found, limit])

  const open = useCallback((row: RequestRow) => setOpenId(row.id), [setOpenId])
  const opened = openId === null ? undefined : (feed?.find((row) => row.id === openId) ?? live?.find((row) => row.id === openId))
  const filtered = Boolean(team ?? model ?? provider ?? result)

  const names = teams?.map((candidate) => candidate.name) ?? []
  const teamOptions = [
    { value: '', label: 'All teams' },
    ...[...names, ...(team && !names.includes(team) ? [team] : [])].map((name) => ({ value: name, label: name })),
  ]

  return (
    <Panel
      title="Latest"
      flush
      actions={
        <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
          {model && <Chip label={`Model ${model}`} onClear={() => filters.setModel(null)} />}
          {provider && <Chip label={`Provider ${provider}`} onClear={() => filters.setProvider(null)} />}
          <Select label="Team" hideLabel value={team ?? ''} onValueChange={(value) => filters.setTeam(value || null)} options={teamOptions} className="w-36 max-sm:flex-1" />
          <Select
            label="Result" hideLabel value={result ?? ''} className="w-36 max-sm:flex-1"
            onValueChange={(value) => filters.setResult(value || null)}
            options={[{ value: '', label: 'All results' }, ...RESULTS]}
          />
          <Button onClick={() => setHeld(held ? null : (live ?? null))} disabled={!live} className="max-sm:w-full sm:min-w-28">
            {held ? <Play /> : <Pause />}
            {held ? (waiting > 0 ? `Resume, ${formatCount(waiting)} new` : 'Resume') : 'Pause'}
          </Button>
        </div>
      }
    >
      {!feed ? (
        requests.isError ? <ErrorState error={requests.error} onRetry={() => void requests.refetch()} /> : <SkeletonRows label="Loading requests" rows={8} />
      ) : (
        <>
          <DataTable
            label="Requests, newest first"
            columns={columns}
            rows={shown}
            rowKey={rowKey}
            onSelect={open}
            selectedKey={opened?.cursor_id ?? null}
            narrow="md"
            className="border-t sm:max-h-[max(24rem,calc(100dvh-16rem))]"
            empty={
              filtered ? (
                <EmptyState title="No request matches these filters" action={<Button onClick={filters.clear}>Clear filters</Button>}>
                  {`The page holds the latest ${formatCount(feed.length)} requests.`}
                </EmptyState>
              ) : (
                <EmptyState title="No requests yet">
                  Send one from the <Link to="/playground" className="text-ink underline underline-offset-2">Playground</Link> with
                  a team key. It appears here within a second of finishing.
                </EmptyState>
              )
            }
          />
          {found.length > shown.length && (
            <div className="border-t px-5 py-2 max-sm:px-4 text-sm text-ink-muted">
              <Button size="sm" variant="quiet" className="-ml-2.5" onClick={() => setLimit(limit + STEP)}>Show {STEP} more</Button>
              <span className="ml-2">{`Showing ${formatCount(shown.length)} of ${formatCount(found.length)}`}</span>
            </div>
          )}
        </>
      )}
      <RequestSheet row={opened} open={openId !== null && feed !== undefined} onClose={() => setOpenId(null)} />
    </Panel>
  )
}

function Chip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <Button size="sm" aria-label={`Remove filter: ${label}`} onClick={onClear}>
      <span className="max-w-40 truncate">{label}</span>
      <X />
    </Button>
  )
}
