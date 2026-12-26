import { useCallback, useMemo, useState } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatCount } from '@/lib/format'
import { useTeamColor } from '@/lib/team-color'
import type { RequestRow } from '@/lib/types'
import { type Flow, hasFocus, inFocus, journeyOf } from '@/lib/journeys'
import { layoutStrip } from './strip'
import { type DiagramProps, Pick, StationText, strokeOf } from './track-diagram'
import { weightOf } from './load'
import { Trains } from './trains'

/** For narrow screens: one model at a time, as a strip map that reads from top to bottom. */
export function StripDiagram(props: DiagramProps) {
  const { network, modelTally, selected } = props
  const names = network.aliases.map((alias) => alias.name)
  const [picked, setPicked] = useState<string | null>(null)
  const current = selected.model ?? picked
  const value = current && names.includes(current) ? current : names[0]
  if (!value) return null
  return (
    <Tabs value={value} onValueChange={(name) => {
      setPicked(name)
      // A model filter belongs to the model on show.
      if (selected.model) props.onToggle('model', name)
    }}>
      <TabsList aria-label="Models">
        {names.map((name) => (
          <TabsTrigger key={name} value={name}>
            {name} <span className="font-normal text-ink-muted">{formatCount(modelTally.get(name) ?? 0)}</span>
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={value}>
        <Strip key={value} {...props} alias={value} />
      </TabsContent>
    </Tabs>
  )
}

function Strip({ alias, network, flows, rows, now, providers, focus, selected, onPreview, onToggle }: DiagramProps & { alias: string }) {
  const lineOf = useTeamColor()
  const strip = useMemo(() => layoutStrip(network, alias), [network, alias])
  const own = useMemo(() => flows.filter((flow) => flow.journey.alias === alias), [flows, alias])
  const total = flows.reduce((sum, flow) => sum + flow.count, 0)
  const wayOfRow = useCallback((row: RequestRow) => strip.way(journeyOf(row)), [strip])
  const focused = hasFocus(focus)
  const label = { onPreview, onToggle, selected }

  const line = (key: string, team: string, d: string, uses: readonly Flow[]) => {
    const { color, pattern } = lineOf(team)
    const sum = (list: readonly Flow[]) => list.reduce((count, use) => count + use.count, 0)
    const count = sum(uses)
    if (count === 0) return null
    const inside = sum(uses.filter(({ journey }) => inFocus(journey, focus)))
    const width = strokeOf(weightOf(count, total), strip.gap)
    return (
      <g key={key} className="fill-none" opacity={focused && inside === 0 ? 0.16 : 1}>
        <path d={d} stroke={color} strokeWidth={pattern === 'cased' ? Math.max(3.4, width) : width} />
        {pattern === 'cased' && <path d={d} stroke="var(--surface)" strokeWidth={1.4} />}
      </g>
    )
  }

  return (
    <div className="relative" style={{ height: strip.height }}>
      <svg aria-hidden width={strip.labelX} height={strip.height} className="absolute top-0 left-0 overflow-visible">
        {strip.lanes.map(({ team, x, y }) => (
          <path key={team} d={`M${x} ${y}V${strip.end}`} className="stroke-track" strokeWidth={2} />
        ))}
        {strip.bypasses.map(({ team, stop, d }) => (
          <path key={`${team} ${stop}`} d={d} className="fill-none stroke-track" strokeWidth={2} />
        ))}
        {strip.lanes.flatMap(({ team, x, y }) =>
          strip.stops.map((stop, index) => line(
            `${team} ${stop.provider}`, team, `M${x} ${index === 0 ? y : strip.stops[index - 1]!.y}V${stop.y}`,
            own.filter(({ journey }) => journey.team === team && strip.reach(journey) >= index),
          )),
        )}
        {strip.bypasses.map((bypass) => line(
          `${bypass.team} direct ${bypass.stop}`, bypass.team, bypass.d,
          own.filter(({ journey }) => strip.bypassOf(journey) === bypass),
        ))}
        <g className="stroke-ink" strokeWidth={2.5}>
          {strip.lanes.map(({ team, x, y }) => <path key={team} d={`M${x - 5} ${y}h10`} />)}
        </g>
        <Trains rows={rows} now={now} wayOf={wayOfRow} />
        <g className="fill-surface stroke-ink" strokeWidth={2}>
          {strip.stops.map(({ provider, y, width }) => (
            <rect key={provider} x={1} y={y - 6} width={width - 2} height={12} rx={6} />
          ))}
        </g>
      </svg>
      {strip.lanes.map(({ team, x, y }) => {
        const mine = own.filter((flow) => flow.journey.team === team)
        const count = mine.reduce((sum, flow) => sum + flow.count, 0)
        const refused = mine.reduce((sum, flow) => sum + (flow.journey.end === 'refused' ? flow.count : 0), 0)
        return (
          <div key={team} className="absolute right-0 flex flex-wrap items-center gap-x-3" style={{ left: x + 18, top: y - 12 }}>
            <Pick kind="team" name={team} count={count} {...label} />
            {refused > 0 && <span className="text-sm whitespace-nowrap">{formatCount(refused)} refused</span>}
          </div>
        )
      })}
      {strip.stops.map(({ provider, y }, index) => (
        <div key={provider} className="absolute right-0" style={{ left: strip.labelX + 6, top: y - 12 }}>
          <Pick kind="provider" name={provider} {...label} className="mx-0" />
          <StationText
            withLamp
            provider={providers.get(provider)}
            tally={strip.tally(own, index)}
            className="px-1.5 text-sm"
          />
        </div>
      ))}
    </div>
  )
}
