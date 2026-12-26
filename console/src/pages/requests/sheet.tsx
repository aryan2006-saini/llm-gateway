import { type ReactNode, useRef } from 'react'
import { CopyButton } from '@/components/ui/copy-button'
import { Sheet } from '@/components/ui/sheet'
import { Signal } from '@/components/ui/signal'
import { TeamChip } from '@/components/ui/team-chip'
import { cn } from '@/lib/cn'
import { describeErrorCode } from '@/lib/errors'
import { formatClock, formatCount, formatMs, formatUsd } from '@/lib/format'
import { useGatewayState } from '@/lib/queries'
import { OUTCOME_SIGNAL, requestSignal } from '@/lib/signals'
import { Link } from '@/lib/router'
import type { RequestRow } from '@/lib/types'
import { journeyOf, passedOver } from '@/lib/journeys'
import { isRefused } from '@/lib/minute'
import { timelineOf } from './timeline'

export function RequestSheet({ row, open, onClose }: { row: RequestRow | undefined; open: boolean; onClose: () => void }) {
  // The row can leave the feed while it is being read.
  const last = useRef<RequestRow | undefined>(undefined)
  if (row) last.current = row
  else if (!open) last.current = undefined
  const shown = row ?? last.current
  const signal = shown && requestSignal(shown)
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={signal ? <Signal state={signal.state}>{signal.label}</Signal> : 'Request not found'}
      description={shown && `${new Date(shown.at).toLocaleDateString('en-US', { day: 'numeric', month: 'long' })}, ${formatClock(shown.at)}, ${formatMs(shown.latency_ms)}`}
    >
      {shown ? <Details row={shown} /> : (
        <p className="text-ink-muted">The gateway keeps only recent requests, and this one is not among those the page has loaded.</p>
      )}
    </Sheet>
  )
}

function Details({ row }: { row: RequestRow }) {
  const error = row.error_code ? describeErrorCode(row.error_code) : null
  return (
    <div className="grid gap-6">
      {error && row.status !== 499 && (
        <div>
          <p className="font-semibold">{error.title}</p>
          <p className="mt-0.5 text-ink-muted">{error.detail}</p>
        </div>
      )}
      {row.status === 499 && <p>The client closed the connection before the answer was complete.</p>}

      <section aria-label="Journey">
        <h3 className="mb-3 font-semibold">Journey</h3>
        <Journey row={row} />
        <Link to={`/?call=${encodeURIComponent(row.id)}`} className="mt-3 inline-flex min-h-(--control-height) items-center font-semibold text-accent hover:underline">
          Show on the map
        </Link>
      </section>

      <section aria-label="Details">
        <h3 className="mb-1 font-semibold">Details</h3>
        <dl className="divide-y">
          <Fact label="Team"><TeamChip team={row.team} /></Fact>
          <Fact label="Model asked for">{row.model}</Fact>
          <Fact label="Served by">{row.provider ? <>{row.provider}<br /><span className="text-ink-muted">{row.upstream_model}</span></> : 'No provider'}</Fact>
          <Fact label="Answer">{row.stream ? 'Streamed' : 'In one piece'}</Fact>
          <Fact label="First token">{row.first_token_ms === null ? (row.stream ? 'None arrived' : 'Only measured for streams') : `after ${formatMs(row.first_token_ms)}`}</Fact>
          <Fact label="Tokens in">{formatCount(row.input_tokens)}</Fact>
          <Fact label="Tokens out">{formatCount(row.output_tokens)}</Fact>
          <Fact label="Cost">
            {formatUsd(row.cost_usd)}
            {row.usage_estimated && <span className="block text-ink-muted">Estimated: the provider reported no usage</span>}
          </Fact>
          <Fact label="HTTP status">{row.status}</Fact>
          <Fact label="Request ID"><Id value={row.id} label="request ID" /></Fact>
          <Fact label="Trace ID">{row.trace_id ? <Id value={row.trace_id} label="trace ID" /> : 'Tracing is off'}</Fact>
        </dl>
      </section>
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(6rem,9rem)_1fr] gap-3 py-2">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}

function Id({ value, label }: { value: string; label: string }) {
  return (
    <span className="-my-1 flex items-center justify-between gap-2">
      <span className="min-w-0 break-all">{value}</span>
      <CopyButton value={value} label={label} />
    </span>
  )
}

const BAR = { clear: 'bg-signal-clear', caution: 'bg-signal-caution', stop: 'bg-signal-stop', off: 'bg-signal-off' }

function Journey({ row }: { row: RequestRow }) {
  const models = useGatewayState().data?.models
  if (isRefused(row)) return <p>The gateway stopped it after {formatMs(row.latency_ms)}. No provider was called and nothing was charged.</p>
  if (row.attempts.length === 0) return <p>The client left before any provider had answered or failed.</p>
  const instead = models && passedOver(journeyOf(row), { models })
  const { steps, elsewhereMs, totalMs } = timelineOf(row)
  const percent = (ms: number) => `${(ms / totalMs) * 100}%`
  return (
    <>
      {instead && (
        <p className="mb-3 text-ink-muted">
          It went straight to {row.attempts[0]!.provider}, not to {instead}, which is tried first for {row.model}. Requests of
          the eval lab are pinned to one provider like this and never fail over.
        </p>
      )}
      <ol className="grid gap-4">
        {steps.map(({ attempt, startMs, repeated }, index) => {
          const { state, label } = OUTCOME_SIGNAL[attempt.outcome]
          const skipped = attempt.outcome === 'circuit_open'
          return (
            <li key={index}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate">
                  <span className="font-semibold">{attempt.provider}</span>
                  <span className="ml-2 text-sm text-ink-muted">{attempt.model}</span>
                </span>
                {!skipped && <span className="shrink-0">{formatMs(attempt.ms)}</span>}
              </div>
              {!skipped && (
                <div aria-hidden className="relative my-1.5 h-2 rounded-marker bg-(--meter-groove)">
                  <div className={cn('absolute inset-y-0 min-w-0.5 rounded-marker', BAR[state])} style={{ left: percent(startMs), width: percent(attempt.ms) }} />
                </div>
              )}
              <div className="text-sm">
                <Signal state={state}>{label}{repeated && ', tried again'}</Signal>
              </div>
            </li>
          )
        })}
      </ol>
      <div aria-hidden className="relative mt-3 flex justify-between border-t pt-1 text-xs text-ink-muted">
        <span>0</span>
        <span>{formatMs(totalMs)}</span>
        {row.first_token_ms !== null && (
          <span className="absolute -top-1 h-2 w-0.5 bg-ink" style={{ left: percent(Math.min(totalMs, row.first_token_ms)) }} />
        )}
      </div>
      <p className="mt-1 text-sm text-ink-muted">
        {row.first_token_ms !== null && `The mark on the scale is the first token, after ${formatMs(row.first_token_ms)}. `}
        {elsewhereMs >= 1 && (steps.length > 1
          ? `Tries are drawn one after the other. Pauses between them and the gateway itself took another ${formatMs(elsewhereMs)}.`
          : `The gateway itself took another ${formatMs(elsewhereMs)}.`)}
      </p>
    </>
  )
}
