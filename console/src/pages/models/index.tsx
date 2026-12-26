import { useMemo } from 'react'
import { Notice } from '@/components/ui/notice'
import { PageHeader, Panel } from '@/components/ui/panel'
import { Signal } from '@/components/ui/signal'
import { EmptyState, ErrorState, SkeletonRows } from '@/components/ui/states'
import { planChain, providerSignal, summarize } from '@/lib/chain'
import { describeWindow } from '@/lib/log-window'
import { useGatewayState, useRequests } from '@/lib/queries'
import type { GatewayState } from '@/lib/types'
import { ChainTrack } from './chain-track'
import { statsByTarget } from './stats'

/** Providers that no chain leads to would otherwise appear nowhere. */
function Unused({ state }: { state: GatewayState }) {
  const used = new Set(state.models.flatMap(({ targets }) => targets.map(({ provider }) => provider)))
  const unused = state.providers.filter(({ name }) => !used.has(name))
  if (unused.length === 0) return null
  return (
    <Panel title="Providers no model uses">
      <ul className="flex flex-wrap gap-x-8 gap-y-2">
        {unused.map((provider) => {
          const { state, label } = providerSignal(provider)
          return (
            <li key={provider.name}>
              <Signal state={state}>
                <span className="font-semibold">{provider.name}</span> <span className="text-ink-muted">{label}</span>
              </Signal>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

export default function ModelsPage() {
  const { data: state, error, refetch } = useGatewayState()
  const { data: feed } = useRequests()

  const chains = useMemo(() => state?.models.map((model) => planChain(model, state.providers)) ?? [], [state])
  const stats = useMemo(() => (feed ? statsByTarget(feed.rows) : null), [feed])

  return (
    <>
      <PageHeader
        title="Models"
        description="Each model name stands for providers that are tried in order until one answers."
      />
      {state && !state.limiter_available && (
        <Notice state="caution" title="Redis is unavailable, so no provider is asked">
          The gateway refuses chat requests before choosing a provider. The order below applies once Redis is back.
        </Notice>
      )}
      {state && chains.length > 0 ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,58rem),1fr))] gap-4">
          {chains.map((chain) => {
            const summary = summarize(chain)
            return (
              <Panel key={chain.alias} title={chain.alias}>
                <p className="mb-5 text-lg font-semibold">
                  <Signal state={summary.state}>{summary.label}</Signal>
                </p>
                <ChainTrack chain={chain} providers={state.providers} stats={stats} />
              </Panel>
            )
          })}
        </div>
      ) : (
        <Panel title="Failover order" flush>
          {state ? (
            <EmptyState title="No models are configured">
              Add one under <code>models</code> in config.yaml and restart the gateway.
            </EmptyState>
          ) : error ? (
            <ErrorState error={error} onRetry={() => void refetch()} />
          ) : (
            <SkeletonRows rows={6} label="Loading models" />
          )}
        </Panel>
      )}
      {state && <div className="mt-4 empty:hidden"><Unused state={state} /></div>}
      {state && (
        <div className="mt-3 grid max-w-prose gap-2 text-sm text-ink-muted">
          <p>
            Prices are in USD per million tokens. {feed && `Attempts are counted in ${describeWindow(feed.rows)}.`}
          </p>
          <p>
            Each gateway replica keeps its own circuits; these are from the one that answered last. An open circuit lets
            one trial request through when its cooldown ends.
          </p>
          <p>To change models, prices or providers, edit config.yaml and restart the gateway.</p>
        </div>
      )}
    </>
  )
}
