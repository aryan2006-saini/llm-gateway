import { describe, expect, it } from 'vitest'
import type { Team, TeamUsage } from '@/lib/types'
import { NOW, cases, request, state } from '@/test/fixtures'
import { byCloseness, projectMonthEnd, refusalsByTeam, teamSignal, usedShares } from './usage'

const [search, support, research, billing] = state.teams as [Team, Team, Team, Team]
const using = (team: Team, usage: Partial<TeamUsage>): Team => ({ ...team, usage: { ...team.usage!, ...usage } })

describe('closeness to a limit', () => {
  it('counts held money as used', () => {
    const team = using(search, { spent_usd: 2, reserved_usd: 1 })
    expect(usedShares(team, team.usage!).budget).toBeCloseTo(0.6)
  })

  it('names the limit that matters most', () => {
    expect(teamSignal(using(search, { remaining_usd: 0, spent_usd: 5 }))).toEqual({ state: 'stop', label: 'Budget used up' })
    expect(teamSignal(support).label).toBe('Budget nearly used')
    expect(teamSignal(research).label).toBe('Near request limit')
    expect(teamSignal(using(search, { tokens_available: -200 })).label).toBe('Near token limit')
    expect(teamSignal(search).state).toBe('clear')
    expect(teamSignal({ ...search, usage: null }).state).toBe('off')
  })

  it('puts used-up budgets first, then teams near a limit, then by budget', () => {
    const empty = { ...using(search, { spent_usd: 5, reserved_usd: 0, remaining_usd: 0 }), name: 'empty' }
    const calm = { ...using(search, { spent_usd: 0.1 }), name: 'calm' }
    const order = byCloseness([calm, search, research, billing, support, empty]).map((team) => team.name)
    expect(order).toEqual(['empty', 'support', 'billing', 'research', 'search', 'calm'])
  })

  it('keeps the configured order when usage is unknown', () => {
    const teams = state.teams.map((team) => ({ ...team, usage: null }))
    expect(byCloseness(teams)).toEqual(teams)
  })
})

describe('month-end projection', () => {
  const day = (n: number) => Date.UTC(2026, 11, n)

  it('extends the average pace to the end of the month', () => {
    const half = Date.UTC(2026, 11, 16, 12)
    const projection = projectMonthEnd(using(search, { spent_usd: 2 }), half)
    expect(projection?.usd).toBeCloseTo(4)
    expect(projection?.runsOutAt).toBeNull()
  })

  it('says when the budget would run out', () => {
    // $4 in ten days leaves $1, which is two and a half days.
    const projection = projectMonthEnd(using(search, { spent_usd: 4 }), day(11))
    expect(projection?.runsOutAt).toBe(day(13) + 12 * 3_600_000)
  })

  it('stays silent when a figure would be a guess', () => {
    expect(projectMonthEnd(search, day(3))).toBeNull() // Too early.
    expect(projectMonthEnd(search, day(5))).not.toBeNull()
    expect(projectMonthEnd(search, Date.UTC(2027, 0, 1))).toBeNull() // The month is over.
    expect(projectMonthEnd(using(search, { spent_usd: 0 }), NOW)).toBeNull()
    expect(projectMonthEnd({ ...search, usage: null }, NOW)).toBeNull()
  })
})

it('counts limit refusals by reason and leaves out provider failures', () => {
  const rows = [
    cases.rateLimited, cases.allFailed, cases.answered,
    request(20, { team: 'research', status: 413, error_code: 'request_too_large' }),
    request(21, { team: 'research', status: 429, error_code: 'rate_limit_exceeded' }),
  ]
  const refusals = refusalsByTeam(rows)
  expect([...refusals.keys()]).toEqual(['research'])
  expect(refusals.get('research')).toEqual([
    { code: 'rate_limit_exceeded', count: 2, lastAt: rows[4]!.at },
    { code: 'request_too_large', count: 1, lastAt: rows[3]!.at },
  ])
})
