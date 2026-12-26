import { cn } from '@/lib/cn'
import { type TeamLine, useTeamColor } from '@/lib/team-color'

/** A short piece of a team's line. Solid for teams 1 to 6, hollow for 7 to 12. */
export function LineMarker({ line, className }: { line: TeamLine; className?: string }) {
  const solid = line.pattern === 'solid'
  return (
    <span
      aria-hidden
      className={cn('inline-block h-2 w-4 shrink-0 rounded-full', !solid && 'border-2', className)}
      style={solid ? { backgroundColor: line.color } : { borderColor: line.color }}
    />
  )
}

/** A team's name with its line colour. The text stays in ink; only the marker has colour. */
export function TeamChip({ team, className }: { team: string; className?: string }) {
  const lineOf = useTeamColor()
  return (
    <span className={cn('inline-flex max-w-full min-w-0 items-center gap-2 align-bottom', className)}>
      <LineMarker line={lineOf(team)} />
      <span className="truncate">{team}</span>
    </span>
  )
}
