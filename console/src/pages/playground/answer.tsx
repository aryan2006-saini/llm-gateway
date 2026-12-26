import { type ReactNode, type UIEvent, useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Panel } from '@/components/ui/panel'
import { Lamp, Signal } from '@/components/ui/signal'
import { Stat, StatGroup } from '@/components/ui/stat'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/cn'
import { describeError, describeErrorCode } from '@/lib/errors'
import { formatCount, formatMs, formatUsd } from '@/lib/format'
import { useGatewayState, useRequests } from '@/lib/queries'
import { OUTCOME_SIGNAL, type SignalText, requestSignal } from '@/lib/signals'
import type { Attempt, RequestRow } from '@/lib/types'
import { RetryLater } from './chat'
import { type Hop, Route, RoutePreview } from './route'
import { type Run, isRunning } from './use-chat'

/** Refused by the gateway, or really failed: decided where the request log decides it. */
function failureSignal(error: unknown): SignalText {
  if (!(error instanceof ApiError)) return { state: 'stop', label: 'Failed' }
  return requestSignal({ status: error.status, error_code: error.code, attempts: [] })
}

function runSignal(run: Run): SignalText {
  if (run.status === 'waiting') return { state: 'off', label: 'Waiting for the first words' }
  if (run.status === 'answering') return { state: 'off', label: 'Answering' }
  if (run.status === 'stopped') return { state: 'off', label: 'Stopped by you' }
  if (run.status === 'failed') return failureSignal(run.error)
  return run.route?.failed.length ? { state: 'caution', label: 'Failed over' } : { state: 'clear', label: 'Answered' }
}

function explain(error: unknown): { title: string; detail: string } {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return { title: 'The team key was not accepted', detail: 'Check the key. The admin key does not work here.' }
    }
    if (error.code === 'budget_exceeded') {
      return { title: describeErrorCode(error.code).title, detail: `${sentence(error.message)} Trying again does not help until next month or until the budget is raised in config.yaml. A lower max tokens may still fit.` }
    }
    if (error instanceof RetryLater) {
      return { title: describeError(error).title, detail: `${sentence(error.message)} Try again in ${formatMs(error.seconds * 1000).replace('.00', '')}.` }
    }
  }
  return describeError(error)
}

const sentence = (text: string) => {
  const start = text.charAt(0).toUpperCase() + text.slice(1)
  return /[.!?]$/.test(start) ? start : `${start}.`
}

function Problem({ error }: { error: unknown }) {
  const { title, detail } = explain(error)
  return (
    <div role="alert" className="flex gap-2.5">
      <Lamp state={failureSignal(error).state} className="mt-0.75" />
      <div>
        <p className="font-semibold">{title}</p>
        <p className="mt-0.5 max-w-prose text-ink-muted">{detail}</p>
      </div>
    </div>
  )
}

/** Every provider asked, in order. The log knows why one failed; the headers, which come first, only that it did. */
export function hopsOf(run: Run, attempts: Attempt[] | undefined): Hop[] {
  if (attempts?.length) {
    return attempts.map(({ provider, model, outcome, ms }) => {
      const { state, label } = OUTCOME_SIGNAL[outcome]
      if (outcome === 'ok') return { provider, state, detail: model }
      return { provider, state, detail: outcome === 'circuit_open' ? label : `${label} after ${formatMs(ms)}` }
    })
  }
  if (!run.route?.provider) return []
  const { failed, provider, model } = run.route
  return [
    ...failed.map((name): Hop => ({ provider: name, state: 'off', detail: 'Did not answer' })),
    { provider, state: run.status === 'failed' ? 'stop' : 'clear', detail: model ?? '' },
  ]
}

function Cost({ run, row, logFailed }: { run: Run; row: RequestRow | undefined; logFailed: boolean }) {
  if (row) return <Stat label="Cost" value={formatUsd(row.cost_usd)} detail={row.usage_estimated ? 'estimated' : undefined} />
  const pending = isRunning(run) ? 'After the answer' : run.route?.requestId && !logFailed ? 'Waiting for the log' : 'Unknown'
  return <Stat label="Cost" value={<Pending>{pending}</Pending>} />
}

const Pending = ({ children }: { children: ReactNode }) => (
  <span className="text-base font-normal text-ink-muted">{children}</span>
)

function Facts({ run, row, logFailed }: { run: Run; row: RequestRow | undefined; logFailed: boolean }) {
  const usage = run.usage ?? (row && { input: row.input_tokens, output: row.output_tokens })
  const wait = <Pending>{isRunning(run) ? 'Waiting' : 'None'}</Pending>
  return (
    <StatGroup>
      {run.streamed && <Stat label="First token" value={run.firstTokenMs === null ? wait : formatMs(run.firstTokenMs)} />}
      <Stat label="Total time" value={run.totalMs === null ? wait : formatMs(run.totalMs)} />
      <Stat
        label="Tokens"
        value={usage ? formatCount(usage.input + usage.output) : <Pending>{isRunning(run) ? 'After the answer' : 'Unknown'}</Pending>}
        detail={usage && `${formatCount(usage.input)} in, ${formatCount(usage.output)} out`}
      />
      <Cost run={run} row={row} logFailed={logFailed} />
    </StatGroup>
  )
}

/** What a screen reader hears: the start and the end, never single tokens. */
function announce(run: Run | null): string {
  if (!run || run.status === 'failed') return '' // Failures are alerts of their own.
  if (run.status === 'waiting') return 'Request sent.'
  if (run.status === 'answering') return 'The answer is arriving.'
  if (run.status === 'stopped') return 'Stopped.'
  return `Answer complete${run.route?.provider ? `, from ${run.route.provider}` : ''}.`
}

const TEXT =
  'text-lg break-words whitespace-pre-wrap [@media(min-width:48rem)_and_(min-height:40rem)]:overflow-y-auto ' +
  '[@media(min-width:48rem)_and_(min-height:40rem)]:max-h-[max(16rem,calc(100dvh-32rem))]'

/**
 * The words of the answer. From tablets up it scrolls by itself, so route and figures stay in view, and
 * follows the end while words arrive unless the reader has scrolled up. Phones scroll the page.
 */
function AnswerText({ run }: { run: Run }) {
  const box = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  useLayoutEffect(() => {
    if (run.text === '') following.current = true
    if (box.current && following.current) box.current.scrollTop = box.current.scrollHeight
  }, [run.text])
  const onScroll = ({ currentTarget: { scrollHeight, scrollTop, clientHeight } }: UIEvent<HTMLElement>) => {
    following.current = scrollHeight - scrollTop - clientHeight < 24
  }
  return (
    <div
      ref={box}
      onScroll={onScroll}
      tabIndex={0}
      aria-label="Text of the answer"
      role="group"
      aria-busy={isRunning(run)}
      className={cn(isRunning(run) && 'min-h-20', TEXT)}
    >
      <div className="max-w-prose">{run.text || <Pending>{emptyText(run)}</Pending>}</div>
    </div>
  )
}

interface AnswerProps {
  run: Run | null
  /** The chosen model, for the route shown before the first request. */
  model: string
  onStop: () => void
  onEdit: () => void
}

export function Answer({ run, model, onStop, onEdit }: AnswerProps) {
  const { data: state } = useGatewayState()
  const { data: feed, isError } = useRequests()
  const id = run?.route?.requestId
  const row = id ? feed?.rows.findLast((candidate) => candidate.id === id) : undefined
  const signal = run && runSignal(run)
  return (
    <Panel
      title="Answer"
      className={cn('flex-1', run && 'max-md:min-h-[75dvh]')}
      actions={
        signal && (
          <div className="flex items-center gap-3">
            <Signal state={signal.state} className="text-sm">{signal.label}</Signal>
            {/* Only where the form with its own Stop is out of sight. */}
            {isRunning(run) && <Button size="sm" onClick={onStop} aria-label="Stop the answer" className={BELOW_FORM}>Stop</Button>}
          </div>
        )
      }
    >
      <p role="status" className="sr-only">{announce(run)}</p>
      {!run && <RoutePreview state={state} model={model} />}
      {run && (
        <div className="grid gap-4">
          <Route label="Providers asked" hops={hopsOf(run, row?.attempts)} />
          {(run.text || run.status !== 'failed') && <AnswerText run={run} />}
          {run.status === 'failed' && <Problem error={run.error} />}
          {run.finishReason === 'length' && (
            <p className="text-ink-muted">The answer reached max tokens and was cut off. Raise the limit to get more.</p>
          )}
          {(run.route || isRunning(run)) && (
            <div className="border-t pt-4">
              <Facts run={run} row={row} logFailed={isError} />
              <p className="mt-3 text-sm text-ink-muted">
                Times are measured in this browser.
                {run.status === 'stopped' && ' The team pays for what the provider had produced until then.'}
              </p>
            </div>
          )}
          {id && (
            <div className="flex flex-wrap items-center gap-x-1 text-sm">
              <span className="text-ink-muted">Request ID</span>
              <code className="ml-1 min-w-0 break-all">{id}</code>
              <CopyButton value={id} label="request ID" />
            </div>
          )}
          {!isRunning(run) && (
            <Button className={cn('justify-self-start', BELOW_FORM)} onClick={onEdit}>Edit the request</Button>
          )}
        </div>
      )}
    </Panel>
  )
}

/** Phones, upright or on their side: form and answer do not fit one screen. */
const BELOW_FORM = '[@media(min-width:48rem)_and_(min-height:40rem)]:hidden'

function emptyText(run: Run): string {
  if (isRunning(run)) return 'Waiting for the first words.'
  return run.status === 'stopped' ? 'Stopped before any text arrived.' : 'The provider returned no text.'
}
