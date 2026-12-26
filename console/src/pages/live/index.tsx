import { Pause, Play, Radio, SkipBack, SkipForward } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { Land } from '@/components/land'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/ui/notice'
import { ErrorState } from '@/components/ui/states'
import { cn } from '@/lib/cn'
import { formatClock, formatCount, formatMs, formatUsd } from '@/lib/format'
import { useGatewayState, useRequests } from '@/lib/queries'
import { Link } from '@/lib/router'
import type { RequestRow } from '@/lib/types'
import { RouteMap } from './map'
import { type Step, headline, stepsOf } from './steps'
import { KINDS, type Kind, useCall } from './use-call'

const STEP_MS = 1100

/** Which step of the call is shown, and playing through them. A call opens at its end. */
function useSteps(call: RequestRow | null) {
  const steps = useMemo(() => (call ? stepsOf(call) : []), [call])
  const [at, setAt] = useState<{ id: string; index: number } | null>(null)
  const [playing, setPlaying] = useState(false)
  const last = steps.length - 1
  const index = call && at?.id === call.id ? Math.min(at.index, last) : last
  const id = call?.id
  useEffect(() => {
    if (!playing || id === undefined) return
    if (index >= last) return setPlaying(false)
    const timer = setTimeout(() => setAt({ id, index: index + 1 }), STEP_MS)
    return () => clearTimeout(timer)
  }, [playing, id, index, last])
  const go = (next: number) => id !== undefined && setAt({ id, index: Math.max(0, Math.min(last, next)) })
  return { steps, index, last, playing, setPlaying, go }
}

export default function LivePage() {
  const state = useGatewayState()
  const requests = useRequests()
  const { call, kind, setKind, following, missing, hold, follow } = useCall(requests.data?.rows)
  const { steps, index, last, playing, setPlaying, go } = useSteps(call)
  const step = steps[index]
  const error = state.data === undefined ? state.error : requests.data === undefined ? requests.error : null

  /** Whoever steps through a call wants to keep it. */
  const jump = (next: number) => {
    if (call) hold(call)
    setPlaying(false)
    go(next)
  }
  const play = () => {
    if (call) hold(call)
    if (!playing && index >= last) go(0)
    setPlaying(!playing)
  }

  return (
    <>
      <Land />
      <div className="grid flex-1 grid-rows-[auto_minmax(27rem,1fr)_auto] gap-x-6 gap-y-4 lg:min-h-[calc(100dvh-4rem)] xl:grid-cols-[minmax(0,1fr)_21.5rem]">
        <div className="grid justify-items-start gap-3">
          <h1 tabIndex={-1} className="rounded-[1.1rem] bg-chip px-4 py-2 text-3xl font-bold max-sm:text-xl">
            {call ? headline(call, steps, index) : 'Live'}
          </h1>
          <div className="flex max-w-full gap-2">
            <Kinds kind={kind} onKind={setKind} />
            <button
              type="button"
              aria-pressed={following}
              disabled={!call}
              onClick={() => (following ? call && hold(call) : follow())}
              className="glass flex min-h-13 min-w-13 items-center justify-center gap-2 rounded-full font-semibold disabled:opacity-50 sm:px-5"
            >
              <Radio aria-hidden className={cn('size-5', following ? 'text-accent' : 'text-ink-muted')} />
              <span className="max-sm:sr-only">{following ? 'Following live' : 'Follow live'}</span>
            </button>
          </div>
          {state.data?.limiter_available === false && (
            <Notice state="caution" title="Redis is unavailable, so requests are refused" className="mb-0">
              The gateway cannot check budgets without it. New requests appear here once Redis is back.
            </Notice>
          )}
        </div>

        <div className="xl:col-start-1">
          {call && state.data ? <RouteMap row={call} steps={steps} index={index} state={state.data} onStep={jump} /> : (
            <div className="grid h-full place-items-center">
              <div className="w-full max-w-md rounded-surface bg-surface">
                {error ? (
                  <ErrorState error={error} onRetry={() => void Promise.all([state.refetch(), requests.refetch()])} />
                ) : (
                  <div role="status" className="px-5 py-8">
                    {missing ? (
                      <>
                        <p className="font-semibold">This call is no longer loaded</p>
                        <p className="mt-1 mb-4 text-ink-muted">The gateway keeps only recent requests.</p>
                        <Button onClick={follow}>Follow live calls</Button>
                      </>
                    ) : requests.data && state.data ? (
                      <>
                        <p className="font-semibold">{KINDS.find(({ value }) => value === kind)!.nothing}</p>
                        <p className="mt-1 text-ink-muted">
                          {kind === 'any'
                            ? <>Send one from the <Link to="/playground" className="text-accent underline underline-offset-2">Playground</Link> with a team key. It appears here within a second of finishing.</>
                            : `None is among the latest ${formatCount(requests.data.rows.length)}. The next one appears here.`}
                        </p>
                      </>
                    ) : 'Loading the latest call'}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div role="group" aria-label="Steps of this call" className="glass flex max-w-full min-w-0 items-center gap-1 justify-self-center rounded-full p-1.5">
            <Button variant="quiet" size="icon" className="size-11" aria-label="Step back" disabled={!call || index <= 0} onClick={() => jump(index - 1)}><SkipBack /></Button>
            <Button variant="primary" size="icon" className="size-11" aria-label={playing ? 'Pause' : 'Play the call'} disabled={!call} onClick={play}>{playing ? <Pause /> : <Play />}</Button>
            <Button variant="quiet" size="icon" className="size-11" aria-label="Next step" disabled={!call || index >= last} onClick={() => jump(index + 1)}><SkipForward /></Button>
            <Dots steps={steps} index={index} onStep={jump} />
        </div>

        {call && step && (
          <aside
            aria-label="This step"
            // While calls come and go by themselves, reading each one out would be noise.
            aria-live={following ? 'off' : 'polite'}
            className="glass grid gap-x-8 gap-y-4 self-start rounded-overlay p-5 md:max-xl:grid-cols-2 xl:col-start-2 xl:row-span-3 xl:row-start-1"
          >
            <StepText step={step} place={`Step ${index + 1} of ${steps.length}`} />
            <Facts call={call} />
          </aside>
        )}
      </div>
    </>
  )
}

function Kinds({ kind, onKind }: { kind: Kind; onKind: (kind: Kind) => void }) {
  return (
    <div role="group" aria-label="Which call to show" className="glass flex max-w-full gap-0.5 rounded-full p-1">
      {KINDS.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          aria-pressed={kind === value}
          onClick={() => onKind(value)}
          className="min-h-11 rounded-full px-4.5 font-medium hover:bg-(--glass-press) aria-pressed:bg-selected aria-pressed:font-semibold aria-pressed:shadow-popover max-sm:px-3.5 max-[23rem]:px-2.5"
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function Dots({ steps, index, onStep }: { steps: readonly Step[]; index: number; onStep: (index: number) => void }) {
  return (
    <div className="flex min-w-0 px-2">
      {steps.map((step, n) => (
        <button
          key={step.id}
          type="button"
          aria-label={`${n + 1}. ${step.title}`}
          aria-current={n === index ? 'step' : undefined}
          onClick={() => onStep(n)}
          className="grid h-11 w-6 min-w-0 shrink items-center px-0.5 sm:w-7"
        >
          <span className={cn('rounded-full', n === index ? 'h-4.5' : 'h-2', n > index ? 'bg-ink/25' : step.tone === 'stop' ? 'bg-(--place-stop)' : 'bg-accent')} />
        </button>
      ))}
    </div>
  )
}

function StepText({ step, place }: { step: Step; place: string }) {
  return (
    <div className="min-w-0">
      <p className="text-ink-muted">{place}</p>
      <h2 className="text-xl font-bold">{step.title}</h2>
      <p className="mt-2">{step.text}</p>
      <pre className="-mx-2 mt-4 rounded-[0.9rem] bg-(--glass-press) px-3.5 py-3 font-mono text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">{step.wire}</pre>
    </div>
  )
}

function Facts({ call }: { call: RequestRow }) {
  return (
    <div className="min-w-0">
      <dl className="divide-y divide-ink/12">
        <Fact label="Finished">{formatClock(call.at + call.latency_ms)}</Fact>
        <Fact label="Model asked for">{call.model}</Fact>
        <Fact label="Answered by">{call.provider ?? 'Nobody'}</Fact>
        <Fact label="Tokens">{formatCount(call.input_tokens + call.output_tokens)}</Fact>
        <Fact label="Cost">{formatUsd(call.cost_usd)}</Fact>
        <Fact label="Total time">{formatMs(call.latency_ms)}</Fact>
      </dl>
      <Link to={`/requests?request=${encodeURIComponent(call.id)}`} className="mt-2 inline-flex min-h-11 items-center font-semibold text-accent hover:underline">
        Open in Requests
      </Link>
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-2">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 truncate font-semibold">{children}</dd>
    </div>
  )
}
