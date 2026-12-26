import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { PageHeader, Panel } from '@/components/ui/panel'
import { Signal } from '@/components/ui/signal'
import { EmptyState, ErrorState, SkeletonRows } from '@/components/ui/states'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { navigate, useSearchParam } from '@/lib/router'
import { useLab, useRunDetail } from './api'
import { Cases } from './cases'
import { Figure } from './figure'
import { History } from './history'
import { NewRun } from './new-run'
import { evalsPath } from './params'
import { RunHeader } from './run-header'
import type { Lab } from './types'

const CONFIG = 'evals:\n  team: evals'

function LabOff() {
  return (
    <Panel title="The lab is off">
      <div className="grid max-w-prose gap-3">
        <p>
          Runs are paid from the budget of a team, so the lab needs one of its own. Add a team under <code>teams</code> in
          config.yaml, name it here, and restart the gateway.
        </p>
        <div className="flex items-start justify-between gap-3 rounded-control bg-surface-sunken py-2 pr-2 pl-3">
          <pre>{CONFIG}</pre>
          <CopyButton value={CONFIG} label="config" />
        </div>
      </div>
    </Panel>
  )
}

function Results({ lab }: { lab: Lab }) {
  const [runId] = useSearchParam('run')
  const [compareId] = useSearchParam('compare')
  const [viewParam] = useSearchParam('view')
  const view = viewParam === 'cases' || viewParam === 'runs' ? viewParam : 'results'

  const id = runId ?? lab.runs[0]?.id
  const summary = lab.runs.find((run) => run.id === id)
  // The list carries all the scores, so the answers are loaded only for the cases or a run too old for the list.
  const detail = useRunDetail(id, view === 'cases' || !summary)
  const run = summary ?? detail.data ?? undefined
  const before = compareId === id ? undefined : lab.runs.find((other) => other.id === compareId)

  if (id === undefined) {
    return (
      <Panel title="Suites">
        <p className="mb-3">No run yet. A run sends these cases to the models you choose and scores the answers.</p>
        <dl className="grid gap-x-8 gap-y-3 md:grid-cols-3">
          {lab.suites.map((suite) => (
            <div key={suite.id} className="border-t pt-2">
              <dt className="font-semibold">{suite.title}</dt>
              <dd className="text-ink-muted">{suite.description} {suite.cases} cases.</dd>
            </div>
          ))}
        </dl>
      </Panel>
    )
  }
  if (!run) {
    if (detail.error) return <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
    if (detail.data === null) {
      return (
        <EmptyState
          title="This run is no longer stored"
          action={<Button onClick={() => navigate(evalsPath({ run: null, case: null }))}>Show the latest run</Button>}
        />
      )
    }
    return <SkeletonRows rows={6} label="Loading the run" />
  }

  return (
    <>
      <RunHeader run={run} before={before} />
      <Tabs value={view} onValueChange={(next) => navigate(evalsPath({ view: next === 'results' ? null : next }), { replace: true })}>
        <TabsList aria-label="Evals views">
          <TabsTrigger value="results">Results</TabsTrigger>
          <TabsTrigger value="cases">Cases</TabsTrigger>
          <TabsTrigger value="runs">All runs ({lab.runs.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="results">
          <Panel title="Pass rate, latency and cost by candidate" flush>
            <Figure run={run} suites={lab.suites} before={before} />
          </Panel>
        </TabsContent>
        <TabsContent value="cases">
          <Panel title="Verdict by case and candidate" flush>
            {detail.data ? <Cases run={detail.data} suites={lab.suites} />
              : detail.error ? <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
              : detail.data === null ? <EmptyState title="This run is no longer stored" />
              : <SkeletonRows rows={8} label="Loading cases" />}
          </Panel>
        </TabsContent>
        <TabsContent value="runs">
          <Panel title="Runs, newest first" flush>
            <History runs={lab.runs} suites={lab.suites} shown={run.id} compared={before?.id} />
          </Panel>
        </TabsContent>
      </Tabs>
    </>
  )
}

export default function EvalsPage() {
  const { data: lab, error, refetch } = useLab()
  const [creating, setCreating] = useSearchParam('new')

  return (
    <>
      <PageHeader
        title="Evals"
        description="Which model can I trust with this task?"
        actions={lab && (
          <Button variant="primary" onClick={() => setCreating('1', { push: true })}>New run</Button>
        )}
      />
      {lab?.simulated && (
        <p role="status" className="mb-4">
          <Signal state="off">Simulated answers: the providers are mocks, so these scores describe no real model.</Signal>
        </p>
      )}
      {lab ? (
        <>
          <Results lab={lab} />
          <NewRun lab={lab} open={creating !== null} onClose={() => setCreating(null)} />
        </>
      ) : lab === null ? <LabOff />
        : error ? <ErrorState error={error} onRetry={() => void refetch()} />
        : <SkeletonRows rows={8} label="Loading the lab" />}
    </>
  )
}
