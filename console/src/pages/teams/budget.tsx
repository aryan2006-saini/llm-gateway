import { Ring } from '@/components/ui/meter'
import { formatShare, formatUsd } from '@/lib/format'
import type { Team } from '@/lib/types'
import { type Projection, budgetState, usedShares } from './usage'

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** Dec 29, in UTC like the budget month. */
export const formatDay = (at: number) => day.format(at)

/** The month's budget: how much of it is taken, the ring with a tick at the projected month end, and the parts. */
export function Budget({ team, projection }: { team: Team; projection: Projection | null }) {
  const { usage, limits } = team
  const budget = formatUsd(limits.monthly_budget_usd)
  if (!usage) {
    return (
      <p>
        <span className="text-xl font-semibold">{budget}</span> <span className="text-ink-muted">budget a month</span>
      </p>
    )
  }
  const spent = formatUsd(usage.spent_usd)
  const held = `${formatUsd(usage.reserved_usd)} held`
  const left = `${formatUsd(usage.remaining_usd)} left`
  const end = projection && projection.usd / limits.monthly_budget_usd
  return (
    <div className="flex items-center gap-4">
      <Ring
        label={`Budget of ${team.name}`}
        value={usage.spent_usd}
        held={usage.reserved_usd}
        max={limits.monthly_budget_usd}
        mark={end !== null && end < 1 ? projection!.usd : null}
        valueText={`${spent} of ${budget} spent, ${held}, ${left}`}
        state={budgetState(team, usage)}
      >
        {formatShare(usedShares(team, usage).budget)}
      </Ring>
      <div className="min-w-0">
        <p><span className="text-lg font-semibold">{spent}</span> <span className="text-ink-muted">of {budget} spent</span></p>
        <p className="mt-0.5 text-sm text-ink-muted">
          {left}
          {usage.reserved_usd > 0 && `, ${held}`}
        </p>
        <p className="text-sm text-ink-muted">{describeProjection(projection)}</p>
      </div>
    </div>
  )
}

function describeProjection(projection: Projection | null): string {
  if (!projection) return 'No projection yet'
  if (projection.runsOutAt) return `Runs out about ${formatDay(projection.runsOutAt)}`
  return `${formatUsd(projection.usd)} by month end`
}
