import { Meter } from '@/components/ui/meter'
import { Lamp } from '@/components/ui/signal'
import { formatCount, formatTokens } from '@/lib/format'
import type { Team } from '@/lib/types'
import { rateState, usedShares } from './usage'

interface BucketProps {
  team: Team
  unit: 'Requests' | 'Tokens'
  left: number | undefined
  limit: number
  share: number
}

function Bucket({ team, unit, left, limit, share }: BucketProps) {
  const format = unit === 'Tokens' ? formatTokens : formatCount
  if (left === undefined) {
    return (
      <p>
        {format(limit)} <span className="text-ink-muted">{unit.toLowerCase()} a minute</span>
      </p>
    )
  }
  const state = rateState(share)
  return (
    <div className="grid content-start gap-1">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <span className="text-ink-muted">{unit}</span>
        <span className="inline-flex items-center gap-1.5">
          {state && <Lamp state={state} />}
          <span>
            {format(left)} <span className="text-ink-muted">of {format(limit)} left</span>
          </span>
        </span>
      </div>
      <Meter
        // Thinner and paler than the budget: this limit refills by itself.
        className="h-1 [--meter-fill:var(--ink-muted)]"
        label={`${unit} per minute used by ${team.name}`}
        value={limit - left}
        max={limit}
        valueText={`${format(left)} of ${format(limit)} left this minute`}
        state={state}
      />
    </div>
  )
}

/** The two per-minute limits. */
export function Buckets({ team }: { team: Team }) {
  const { usage, limits } = team
  const shares = usage && usedShares(team, usage)
  return (
    <>
      <Bucket team={team} unit="Requests" left={usage?.requests_available} limit={limits.requests_per_minute} share={shares?.requests ?? 0} />
      <Bucket team={team} unit="Tokens" left={usage?.tokens_available} limit={limits.tokens_per_minute} share={shares?.tokens ?? 0} />
    </>
  )
}
