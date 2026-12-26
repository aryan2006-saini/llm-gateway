import { useMemo, useState, useSyncExternalStore } from 'react'
import { Notice } from '@/components/ui/notice'
import { PageHeader, Panel } from '@/components/ui/panel'
import { Sheet } from '@/components/ui/sheet'
import { Signal } from '@/components/ui/signal'
import { EmptyState, ErrorState, SkeletonRows } from '@/components/ui/states'
import { TeamChip } from '@/components/ui/team-chip'
import { formatCount } from '@/lib/format'
import { describeWindow } from '@/lib/log-window'
import { useGatewayState, useRequests } from '@/lib/queries'
import { useSearchParam } from '@/lib/router'
import type { SignalState } from '@/lib/signals'
import type { Team } from '@/lib/types'
import { TeamDetail } from './team-detail'
import { TeamList, type TeamRow } from './team-list'
import { byCloseness, projectMonthEnd, refusalsByTeam, teamSignal } from './usage'

/** From here the list and one team's detail fit side by side. */
const BESIDE = '(min-width: 90rem)'

function useBeside() {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia?.(BESIDE)
      query?.addEventListener('change', onChange)
      return () => query?.removeEventListener('change', onChange)
    },
    () => window.matchMedia?.(BESIDE).matches ?? false,
  )
}

/** Keeps rows where they are while someone points at them; figures still update. */
function useSteadyOrder(teams: Team[]) {
  const [held, setHeld] = useState<string[] | null>(null)
  const place = (team: Team) => {
    const index = held?.indexOf(team.name) ?? -1
    return index < 0 ? Infinity : index
  }
  return {
    teams: held ? teams.toSorted((a, b) => place(a) - place(b) || 0) : teams,
    hold: {
      onPointerEnter: () => setHeld(teams.map((team) => team.name)),
      onPointerLeave: () => setHeld(null),
    },
  }
}

const SUMMARY: { state: SignalState; words: string }[] = [
  { state: 'stop', words: 'out of budget' },
  { state: 'caution', words: 'near a limit' },
  { state: 'clear', words: 'within limits' },
]

/** The page's answer in one line: how many teams stand where. */
function Summary({ teams }: { teams: Team[] }) {
  const states = teams.map((team) => teamSignal(team).state)
  return (
    <p className="flex flex-wrap gap-x-5 gap-y-1">
      {SUMMARY.map(({ state, words }) => {
        const count = states.filter((candidate) => candidate === state).length
        return count > 0 && <Signal key={state} state={state}>{formatCount(count)} {words}</Signal>
      })}
    </p>
  )
}

export default function TeamsPage() {
  const { data: state, error, refetch } = useGatewayState()
  const { data: feed } = useRequests()
  const [selected, select] = useSearchParam('team')
  const beside = useBeside()

  const { teams, hold } = useSteadyOrder(useMemo(() => byCloseness(state?.teams ?? []), [state]))
  const refusals = useMemo(() => feed && refusalsByTeam(feed.rows), [feed])
  const now = state?.generated_at ?? 0
  const rows = teams.map((team): TeamRow => ({
    team,
    projection: projectMonthEnd(team, now),
    refusals: refusals ? (refusals.get(team.name) ?? []) : null,
  }))

  // Beside the list there is always a team: the one closest to a limit when the page opened.
  const [first, setFirst] = useState<string>()
  if (first === undefined && rows[0]) setFirst(rows[0].team.name)
  const find = (name: string | null | undefined) => rows.find((row) => row.team.name === name)
  const open = find(selected) ?? (beside ? (find(first) ?? rows[0]) : undefined)
  const signal = open && teamSignal(open.team)

  return (
    <>
      <PageHeader
        title="Teams"
        description="The fuller a ring or bar, the closer the limit. Teams at or near one come first."
      />
      {state && !state.limiter_available && (
        <Notice state="caution" title="Redis is unavailable, so usage is unknown">
          The gateway refuses chat requests until Redis is back. The limits below still apply after that.
        </Notice>
      )}
      <div className="grid items-start gap-4 min-[90rem]:grid-cols-[minmax(0,1fr)_minmax(24rem,32%)]">
        <div className="min-w-0">
          <Panel title="Usage and limits" flush actions={<Summary teams={teams} />}>
            {state ? (
              rows.length > 0 ? (
                <div {...hold}>
                  <TeamList rows={rows} selected={open?.team.name} onSelect={(name) => select(name, { push: !beside })} />
                </div>
              ) : (
                <EmptyState title="No teams are configured">
                  Add one under <code>teams</code> in config.yaml and restart the gateway.
                </EmptyState>
              )
            ) : error ? (
              <ErrorState error={error} onRetry={() => void refetch()} />
            ) : (
              <SkeletonRows label="Loading teams" />
            )}
          </Panel>
          {rows.length > 0 && (
            <div className="mt-3 grid max-w-prose gap-2 text-sm text-ink-muted">
              {state?.limiter_available && (
                <p>
                  The paler part of a ring is held for requests that are still running. The tick is where the month
                  would end at its average pace, shown once a tenth of the month has passed.
                </p>
              )}
              {feed && <p>Refused requests are counted in {describeWindow(feed.rows)}.</p>}
              <p>To change a limit, edit the team in config.yaml and restart the gateway.</p>
            </div>
          )}
        </div>
        {beside && open && signal && (
          <Panel
            title={open.team.name}
            actions={<Signal state={signal.state}>{signal.label}</Signal>}
            className="sticky top-4 max-h-[calc(100dvh-2rem)] overflow-y-auto"
          >
            <TeamDetail row={open} log={feed?.rows} />
          </Panel>
        )}
      </div>
      {!beside && open && signal && (
        <Sheet
          open
          onOpenChange={(next) => !next && select(null)}
          title={<TeamChip team={open.team.name} />}
          description={<Signal state={signal.state}>{signal.label}</Signal>}
        >
          <TeamDetail row={open} log={feed?.rows} />
        </Sheet>
      )}
    </>
  )
}
