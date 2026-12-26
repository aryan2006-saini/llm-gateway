import { Signal } from '@/components/ui/signal'
import { planChain } from '@/lib/chain'
import type { SignalState } from '@/lib/signals'
import type { GatewayState, Model, Provider } from '@/lib/types'

export interface Hop {
  provider: string
  state: SignalState
  detail: string
}

/** Providers in the order they are asked: down the page when narrow, along a line when there is room. */
export function Route({ label, hops }: { label: string; hops: readonly Hop[] }) {
  if (hops.length === 0) return null
  return (
    <div className="@container">
      <ol aria-label={label} className="grid @lg:flex @lg:flex-wrap @lg:gap-y-3">
        {hops.map(({ provider, state, detail }, index) => (
          <li key={index} className="relative pb-3 last:pb-0 @lg:flex @lg:items-start @lg:pb-0">
            {index < hops.length - 1 && <span aria-hidden className="absolute top-5 bottom-0 left-1.25 w-1 bg-track @lg:hidden" />}
            <div className="min-w-0">
              <Signal state={state} className="font-semibold">{provider}</Signal>
              <p className="pl-5 text-sm break-words text-ink-muted">{detail}</p>
            </div>
            {index < hops.length - 1 && <span aria-hidden className="mx-3 mt-2 h-1 w-8 shrink-0 bg-track max-@lg:hidden" />}
          </li>
        ))}
      </ol>
    </div>
  )
}

const plannedHops = (model: Model, providers: readonly Provider[]): Hop[] =>
  planChain(model, providers).stops.map(({ target, signal, note }) => ({ provider: target.provider, state: signal.state, detail: note }))

/** Fills the answer's place before the first request: the chosen model's route, or every model's until a key is entered. */
export function RoutePreview({ state, model }: { state: GatewayState | undefined; model: string }) {
  const chosen = state?.models.filter(({ alias }) => alias === model) ?? []
  const models = chosen.length > 0 ? chosen : (state?.models ?? [])
  return (
    <div className="grid gap-5">
      <p className="max-w-prose text-ink-muted">
        The answer appears here, with the provider that gave it, how long it took and what it cost.
        {models.length > 0 && (state?.limiter_available ? ' This is the route right now:' : ' This is the route once Redis is back:')}
      </p>
      {state && models.map((entry) => (
        <section key={entry.alias} aria-label={`Route of ${entry.alias}`} className="border-t pt-4">
          <h3 className="mb-2.5 text-lg font-semibold">{entry.alias}</h3>
          <Route label={`Providers for ${entry.alias}`} hops={plannedHops(entry, state.providers)} />
        </section>
      ))}
    </div>
  )
}
