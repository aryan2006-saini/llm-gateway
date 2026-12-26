import { type CSSProperties, useMemo, useState } from 'react'
import { Notice } from '@/components/ui/notice'
import { PageHeader, Panel } from '@/components/ui/panel'
import { Stat, StatGroup } from '@/components/ui/stat'
import { ErrorState, Skeleton } from '@/components/ui/states'
import { formatClock, formatCount, formatMs, formatShare, formatUsd } from '@/lib/format'
import { useGatewayState, useRequests } from '@/lib/queries'
import type { GatewayState, RequestRow } from '@/lib/types'
import { type Flow, type Focus, describeRoute, flowsOf, hasFocus, networkOf } from '@/lib/journeys'
import { MIN_HEIGHT, fits } from './layout'
import { type Figures, WINDOW_MS, figuresOf, lastMinute } from '@/lib/minute'
import { StripDiagram } from './strip-diagram'
import { describeTally, TrackDiagram } from './track-diagram'
import { tallyOf } from './tally'
import { type Filters, useFilters, useToggle } from '@/lib/filters'
import { Link } from '@/lib/router'
import { useGatewayClock, useStable, useWidth } from './use-traffic'

/** The diagram is laid out for these sizes. In pixels, or enlarged text would grow twice inside the zoom. */
const PIXELS = {
  '--spacing': '4px',
  '--text-xs': '12px', '--text-xs--line-height': '16px',
  '--text-sm': '13px', '--text-sm--line-height': '18px',
  '--text-base': '14px', '--text-base--line-height': '20px',
  '--control-height': '44px',
  fontSize: '14px', lineHeight: '20px',
} as CSSProperties
const NO_ROWS: RequestRow[] = []

/** The last minute of all teams: figures and track diagram. Renders every second. */
export default function TrafficPage() {
  const filters = useFilters()
  const state = useGatewayState()
  const requests = useRequests()
  const now = useGatewayClock()
  const feed = requests.data?.rows ?? NO_ROWS
  const { rows, coversMs } = lastMinute(feed, now)
  const flows = flowsOf(rows)
  const stableFlows = useStable(flows, JSON.stringify(flows.map((flow) => [flow.journey.key, flow.count])))

  const seconds = Math.round(coversMs / 1000)
  const basis = requests.isError && requests.data
    ? `Requests that finished in the ${seconds} seconds before ${formatClock(now)}, the last time the log could be read.`
    : coversMs < WINDOW_MS
      ? `Requests that finished in the last ${seconds} seconds. Traffic is too high for this page to hold a full minute.`
      : 'Requests that finished in the last 60 seconds.'

  return (
    <>
      <PageHeader title="Traffic" description={basis} />
        {state.data?.limiter_available === false && (
          <Notice state="caution" title="Redis is unavailable, so requests are refused">
            The gateway cannot check budgets without it. New requests appear here once Redis is back.
          </Notice>
        )}
      <KeyFigures figures={requests.data ? figuresOf(rows) : null} />
      <Panel title="Routes taken" actions={<ToRequests filters={filters} />}>
        {state.data ? (
          <Diagram state={state.data} flows={stableFlows} rows={feed} loaded={Boolean(requests.data)} now={now} filters={filters} />
        ) : state.isError ? (
          <ErrorState error={state.error} onRetry={() => void state.refetch()} />
        ) : (
          <div role="status" className="grid h-[360px] content-evenly">
            <span className="sr-only">Loading the track diagram</span>
            {[0, 1, 2, 3].map((line) => <Skeleton key={line} className="h-0.5" />)}
          </div>
        )}
      </Panel>
    </>
  )
}

/** On to the requests behind the diagram, with whatever is selected in it. */
function ToRequests({ filters: { team, model, provider } }: { filters: Filters }) {
  const chosen = Object.entries({ team, model, provider }).filter((entry): entry is [string, string] => entry[1] !== null)
  return (
    <Link
      to={hasFocus({ team, model, provider }) ? `/requests?${new URLSearchParams(chosen)}` : '/requests'}
      className="inline-flex min-h-(--control-height) items-center font-semibold text-accent hover:underline"
    >
      {chosen.length > 0 ? `Show requests of ${chosen.map(([, name]) => name).join(', ')}` : 'Show all requests'}
    </Link>
  )
}

function KeyFigures({ figures }: { figures: Figures | null }) {
  const none = '\u2013'
  const share = (count: number) => figures && count > 0 ? formatShare(count / figures.requests) : undefined
  return (
    <StatGroup lines className="mb-5 rounded-surface bg-surface px-5 py-4 max-sm:mb-4 max-sm:px-4 max-sm:py-2 sm:gap-x-10">
      <Stat label="Requests" value={figures ? formatCount(figures.requests) : none} detail={figures && figures.failed > 0 ? `${formatCount(figures.failed)} failed` : undefined} />
      <Stat label="Failed over" value={figures ? formatCount(figures.failedOver) : none} detail={figures && share(figures.failedOver)} />
      <Stat label="Refused by the gateway" value={figures ? formatCount(figures.refused) : none} detail={figures && share(figures.refused)} />
      <Stat
        label="p95 latency"
        value={figures?.p95Ms != null ? formatMs(figures.p95Ms) : none}
        detail={figures && figures.answered > 0 ? `of ${formatCount(figures.answered)} answered` : undefined}
      />
      <Stat label="Spend" value={figures ? formatUsd(figures.spentUsd) : none} />
    </StatGroup>
  )
}

function Legend() {
  return (
    <ul aria-label="Line widths, as shares of all requests" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-3 text-xs text-ink-muted">
      {[['No requests', 2, 'stroke-track'], ['Under 10%', 2.4, 'stroke-ink'], ['10 to 35%', 4, 'stroke-ink'], ['Over 35%', 6, 'stroke-ink']].map(
        ([label, width, color]) => (
          <li key={label} className="flex items-center gap-1.5">
            <svg aria-hidden width="20" height="8" className={String(color)}>
              <path d="M0 4h20" strokeWidth={width} />
            </svg>
            {label}
          </li>
        ),
      )}
    </ul>
  )
}

interface DiagramFrameProps {
  state: GatewayState
  flows: readonly Flow[]
  rows: readonly RequestRow[]
  loaded: boolean
  now: number
  filters: Filters
}

function Diagram({ state, flows, rows, loaded, now, filters }: DiagramFrameProps) {
  const [frame, measured, textScale] = useWidth<HTMLDivElement>()
  // The diagram is laid out in pixels. Enlarged text enlarges all of it, so that names keep their place.
  const width = measured === null ? null : Math.floor(measured / textScale)
  const [preview, setPreview] = useState<Focus | null>(null)
  const toggle = useToggle(filters)
  const { team, model, provider } = filters
  const selected = useMemo(() => ({ team, model, provider }), [team, model, provider])

  // From the whole feed: a route that the log taught stays while its requests are listed below.
  const known = useMemo(() => flowsOf(rows), [rows])
  const fresh = networkOf(state, known)
  const network = useStable(fresh, JSON.stringify(fresh))
  const wide = useMemo(() => width !== null && fits(network, width), [network, width])
  const tally = useMemo(() => tallyOf(flows), [flows])
  const providers = useMemo(() => new Map(state.providers.map((provider) => [provider.name, provider])), [state])
  const minHeight = Math.min(760, Math.max(MIN_HEIGHT, innerHeight - 440))
  const props = {
    network, flows, rows, now, providers, selected,
    teamTally: tally.teams, modelTally: tally.models, providerTally: tally.providers,
    focus: preview ?? selected, onPreview: setPreview, onToggle: toggle,
  }
  return (
    <div ref={frame}>
      {/* Trains start with the second load, so the diagram waits for the first. */}
      <div style={{ ...PIXELS, zoom: textScale }}>
        {width !== null && loaded && (wide ? <TrackDiagram {...props} width={width} minHeight={minHeight} /> : <StripDiagram {...props} />)}
      </div>
      {width !== null && !loaded && <div className="h-[360px]" />}
      <Legend />
      <RouteTable flows={flows} providers={tally.providers} state={state} />
    </div>
  )
}

/** The diagram in words, for screen readers. */
function RouteTable({ flows, providers, state }: Pick<DiagramFrameProps, 'flows' | 'state'> & { providers: ReturnType<typeof tallyOf>['providers'] }) {
  return (
    <div className="sr-only">
      <table>
        <caption>Routes taken by the requests of the last minute</caption>
        <thead>
          <tr><th>Team</th><th>Model</th><th>Route</th><th>Requests</th></tr>
        </thead>
        <tbody>
          {flows.map(({ journey, count }) => (
            <tr key={journey.key}>
              <td>{journey.team}</td>
              <td>{journey.alias}</td>
              <td>{describeRoute(journey, state)}</td>
              <td>{count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul aria-label="Providers">
        {state.providers.map(({ name, circuit }) => (
          <li key={name}>{`${name}: circuit ${circuit.replace('_', ' ')}. ${describeTally(providers.get(name))}.`}</li>
        ))}
      </ul>
    </div>
  )
}
