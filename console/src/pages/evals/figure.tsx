import type { CSSProperties, ReactNode } from 'react'
import { Lamp, Signal } from '@/components/ui/signal'
import { cn } from '@/lib/cn'
import { formatCount, formatMs, formatUsd } from '@/lib/format'
import { Link } from '@/lib/router'
import { evalsPath } from './params'
import { MEANING, conclude, describeChange, isAbove, niceMax, shortNames, wasEdited } from './scores'
import type { Performance, RunSummary, Score, Suite } from './types'

const percent = (share: number) => `${Math.round(share * 100)}%`
const at = (share: number) => ({ left: `${Math.min(1, Math.max(0, share)) * 100}%` })
const between = (from: number, to: number) => ({ ...at(from), right: `${(1 - Math.min(1, to)) * 100}%` })

/** The drawing area of one row, with its scale lines. Everything in it is also in the text beside it. */
function Plot({ ticks, tall, children }: { ticks: number; tall?: boolean; children?: ReactNode }) {
  return (
    <div aria-hidden className={cn('relative mx-1.5', tall ? 'h-8' : 'h-5')}>
      {Array.from({ length: ticks }, (_, tick) => (
        <span key={tick} className="absolute inset-y-0 w-px -translate-x-1/2 bg-rule" style={at(tick / (ticks - 1))} />
      ))}
      {children}
    </div>
  )
}

function Dot({ share, className }: { share: number; className?: string }) {
  return (
    <span
      className={cn('absolute size-3 -translate-1/2 rounded-full bg-ink ring-2 ring-surface', className)}
      style={at(share)}
    />
  )
}

function Axis({ labels }: { labels: string[] }) {
  return (
    <div aria-hidden className="mx-1.5 flex justify-between text-xs text-ink-muted">
      {labels.map((label, index) => (
        <span key={label} className={cn('flex w-0 whitespace-nowrap', index === labels.length - 1 ? 'justify-end' : index > 0 && 'justify-center')}>
          {label}
        </span>
      ))}
    </div>
  )
}

/** Plot and reading side by side, the rest below. */
const LINE = 'grid grid-cols-[minmax(0,1fr)_var(--reading)] items-center gap-x-2'

interface MeasureProps {
  title: string
  /** What the rows show together. */
  conclusion?: string
  meaning: string
  note?: string
  axis: string[]
  rows: { candidate: string; content: ReactNode }[]
  nameOf: (candidate: string) => string
  /** In the wide figure the names stand once, at the left. */
  tabular: boolean
  /** Room for the reading beside the plot. */
  reading: string
}

function Measure({ title, conclusion, meaning, note, axis, rows, nameOf, tabular, reading }: MeasureProps) {
  return (
    <section
      aria-label={title}
      style={{ '--reading': reading } as CSSProperties}
      className={cn('min-w-0 px-5 max-sm:px-4', tabular && '@6xl:row-span-full @6xl:grid @6xl:grid-rows-subgrid @6xl:px-3')}
    >
      <h3 className="text-base font-semibold">{title}</h3>
      <div className="mt-1 mb-3 grid content-start gap-1 text-sm">
        {conclusion && <p>{conclusion}</p>}
        <p className="text-ink-muted">{meaning}</p>
        {note && (
          <p>
            <Signal state="caution">{note}</Signal>
          </p>
        )}
      </div>
      <div className={LINE}>
        <Axis labels={axis} />
      </div>
      <ul className="contents">
        {rows.map(({ candidate, content }) => (
          <li key={candidate} className={cn('border-t py-2.5', tabular && '@6xl:-mx-3')}>
            <div className={cn(tabular && '@6xl:px-3')}>
              <p className={cn('mb-0.5 font-semibold break-words', tabular && '@6xl:sr-only')}>{nameOf(candidate)}</p>
              {content}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

const NONE = <span className="text-ink-muted">None yet</span>

function PassRate({ score, before, comparing, edited }: {
  score: Score
  before: Score | undefined
  comparing: boolean
  edited: boolean
}) {
  const { rate, low, high, passed, failed, errors } = score
  const changed = before && !edited && (isAbove(score, before) || isAbove(before, score))
  return (
    <>
      <div className={LINE}>
        <Plot ticks={5} tall={comparing}>
          {rate !== null && low !== null && high !== null && (
            <>
              <span className="absolute top-2.5 h-1 -translate-y-1/2 bg-rule-strong" style={between(low, high)} />
              <Dot share={rate} className="top-2.5" />
            </>
          )}
          {before && before.rate !== null && before.low !== null && before.high !== null && (
            <>
              <span className="absolute top-6 h-px bg-rule-strong" style={between(before.low, before.high)} />
              <span
                className="absolute top-6 size-2.5 -translate-1/2 rounded-full border-2 border-ink bg-surface"
                style={at(before.rate)}
              />
            </>
          )}
        </Plot>
        <span className="text-right text-lg font-semibold">{rate === null ? '' : percent(rate)}</span>
      </div>
      <div className="mt-0.5 flex flex-wrap justify-between gap-x-4 text-sm text-ink-muted">
        {rate === null || low === null || high === null ? (
          <span>No score yet</span>
        ) : (
          <>
            <span>
              <span className="sr-only">95% interval </span>
              {percent(low)} to {percent(high)}
            </span>
            <Link
              to={evalsPath({
                view: 'cases', suite: score.suite, candidate: score.candidate, show: failed ? 'failures' : null, tag: null,
              })}
              className="text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink pointer-coarse:-my-3 pointer-coarse:py-3"
            >
              {formatCount(passed)} of {formatCount(passed + failed)} passed
            </Link>
          </>
        )}
      </div>
      {errors > 0 && (
        <p className="mt-0.5 flex items-center gap-1.5 text-sm">
          <Lamp state="caution" />
          {errors} provider {errors === 1 ? 'error' : 'errors'}, not scored
        </p>
      )}
      {comparing && rate !== null && (
        <p className={cn('mt-0.5 text-sm', changed ? 'font-semibold' : 'text-ink-muted')}>{describeChange(score, before, edited)}</p>
      )}
    </>
  )
}

function Latency({ performance: { p50_ms, p95_ms }, before, max }: { performance: Performance; before?: Performance; max: number }) {
  if (p50_ms === null || p95_ms === null) return NONE
  return (
    <>
      <div className={LINE}>
        <Plot ticks={3}>
          <span className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-rule-strong" style={between(p50_ms / max, p95_ms / max)} />
          <span className="absolute top-1/2 h-3 w-0.5 -translate-1/2 bg-ink" style={at(p95_ms / max)} />
          <Dot share={p50_ms / max} className="top-1/2" />
        </Plot>
        <span className="text-right font-semibold">
          <span className="sr-only">Median </span>
          {formatMs(p50_ms)}
        </span>
      </div>
      <p className="mt-0.5 text-sm text-ink-muted">95% within {formatMs(p95_ms)}</p>
      {before?.p50_ms != null && before.p95_ms !== null && (
        <p className="mt-0.5 text-sm text-ink-muted">
          Before: {formatMs(before.p50_ms)}, 95% within {formatMs(before.p95_ms)}
        </p>
      )}
    </>
  )
}

function Cost({ performance, before, max }: { performance: Performance; before?: Performance; max: number }) {
  const { cost_per_pass_usd: perPass, cost_usd, requests } = performance
  if (requests === 0) return NONE
  return (
    <>
      <div className={LINE}>
        <Plot ticks={3}>
          {perPass !== null && <span className="absolute top-1/2 left-0 h-2 -translate-y-1/2 bg-ink" style={{ width: `${(perPass / max) * 100}%` }} />}
        </Plot>
        <span className="text-right font-semibold">{perPass === null ? 'No pass' : formatUsd(perPass)}</span>
      </div>
      <p className="mt-0.5 text-sm text-ink-muted">{formatUsd(cost_usd)} in total</p>
      {before?.cost_per_pass_usd != null && (
        <p className="mt-0.5 text-sm text-ink-muted">Before: {formatUsd(before.cost_per_pass_usd)} per pass</p>
      )}
    </>
  )
}

interface FigureProps {
  run: RunSummary
  suites: readonly Suite[]
  before?: RunSummary
}

/** One row per candidate, one column per measure. On narrow screens the columns are stacked. */
export function Figure({ run, suites, before }: FigureProps) {
  const nameOf = shortNames(run.candidates)
  const measured = run.candidates.flatMap((id) => run.performance.find(({ candidate }) => candidate === id) ?? [])
  const earlier = (id: string) => before?.performance.find(({ candidate }) => candidate === id)
  const slowest = niceMax(Math.max(0, ...measured.map(({ p95_ms }) => p95_ms ?? 0)))
  const dearest = niceMax(Math.max(0, ...measured.map(({ cost_per_pass_usd }) => cost_per_pass_usd ?? 0)))
  // More than three suites do not fit in one row of columns, so every one keeps its own names.
  const tabular = run.suites.length <= 3
  const shared = { nameOf, tabular }

  return (
    <div className="@container">
      <div className="flex flex-wrap gap-x-6 gap-y-1 border-b px-5 max-sm:px-4 pb-3 text-sm text-ink-muted">
        <span className="flex items-center gap-2">
          <span aria-hidden className="relative h-3 w-9 shrink-0">
            <span className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 bg-rule-strong" />
            <span className="absolute top-1/2 left-1/2 size-3 -translate-1/2 rounded-full bg-ink ring-2 ring-surface" />
          </span>
          Pass rate, with the range the true rate lies in with 95% confidence
        </span>
        {before && (
          <span className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 shrink-0 rounded-full border-2 border-ink" />
            Earlier run
          </span>
        )}
      </div>
      <div
        className={cn(
          'grid gap-y-8 py-4 @2xl:grid-cols-2',
          tabular
            ? '@6xl:grid-cols-[minmax(9rem,auto)_repeat(var(--suites),minmax(12rem,1.5fr))_repeat(2,minmax(10.5rem,1fr))] @6xl:grid-rows-[repeat(var(--rows),auto)] @6xl:gap-y-0 @6xl:pb-0'
            : '@6xl:grid-cols-3',
        )}
        style={{ '--suites': run.suites.length, '--rows': run.candidates.length + 3 } as CSSProperties}
      >
        {tabular && (
          <div aria-hidden className="row-span-full hidden grid-rows-subgrid @6xl:grid">
            {run.candidates.map((id, index) => (
              <div key={id} style={{ gridRow: index + 4 }} className="border-t py-2.5 pr-3 pl-4">
                <p className="font-semibold break-words">{id.slice(id.indexOf('/') + 1)}</p>
                <p className="text-sm text-ink-muted">{id.slice(0, id.indexOf('/'))}</p>
              </div>
            ))}
          </div>
        )}
        {run.suites.map((id) => {
          const suite = suites.find((candidate) => candidate.id === id)
          const scores = run.candidates.flatMap((candidate) =>
            run.scores.find((score) => score.suite === id && score.candidate === candidate) ?? [])
          const edited = before !== undefined && wasEdited(id, run, before)
          return (
            <Measure
              key={id}
              {...shared}
              reading="3rem"
              title={suite?.title ?? id}
              conclusion={conclude(scores, nameOf)}
              meaning={suite ? MEANING[suite.category] : 'Higher is better.'}
              note={edited ? 'This suite was edited between the two runs. A difference may come from the cases, so none is called a change.' : undefined}
              axis={['0%', '50%', '100%']}
              rows={scores.map((score) => ({
                candidate: score.candidate,
                content: (
                  <PassRate
                    score={score}
                    before={before?.scores.find((old) => old.suite === id && old.candidate === score.candidate)}
                    comparing={before !== undefined}
                    edited={edited}
                  />
                ),
              }))}
            />
          )
        })}
        <Measure
          {...shared}
          reading="4.25rem"
          title="Latency"
          meaning="Lower is better. The dot is the median, the end of the line covers 95% of answers."
          axis={['0', formatMs(slowest)]}
          rows={measured.map((performance) => ({
            candidate: performance.candidate,
            content: <Latency performance={performance} before={earlier(performance.candidate)} max={slowest} />,
          }))}
        />
        <Measure
          {...shared}
          reading="5.5rem"
          title="Cost per pass"
          meaning="Lower is better. All a candidate cost, divided by the cases it passed."
          axis={['$0', formatUsd(dearest)]}
          rows={measured.map((performance) => ({
            candidate: performance.candidate,
            content: <Cost performance={performance} before={earlier(performance.candidate)} max={dearest} />,
          }))}
        />
      </div>
    </div>
  )
}
