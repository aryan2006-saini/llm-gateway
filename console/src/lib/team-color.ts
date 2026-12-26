import { useCallback, useMemo } from 'react'
import { useGatewayState } from './queries'

const HUES = 6

export interface TeamLine {
  /** A CSS colour for fills and strokes. It follows the theme. */
  color: string
  /** `cased` is a hollow line: teams 7 to 12 reuse the hues in this second form. */
  pattern: 'solid' | 'cased'
}

const NO_LINE: TeamLine = { color: 'var(--line-none)', pattern: 'solid' }

/** The line of the team at `index` in `state.teams`. Past twelve teams, or unknown: neutral. */
export function teamLine(index: number): TeamLine {
  if (index < 0 || index >= HUES * 2) return NO_LINE
  return {
    color: `var(--line-${(index % HUES) + 1})`,
    pattern: index < HUES ? 'solid' : 'cased',
  }
}

/** Looks up a team's line by name. The same team has the same line on every page. */
export function useTeamColor(): (team: string) => TeamLine {
  const teams = useGatewayState().data?.teams
  // A string, so that polling does not hand out a new function every two seconds.
  const order = JSON.stringify(teams?.map((team) => team.name) ?? [])
  const lines = useMemo(
    () => new Map((JSON.parse(order) as string[]).map((name, index) => [name, teamLine(index)])),
    [order],
  )
  return useCallback((team) => lines.get(team) ?? NO_LINE, [lines])
}
