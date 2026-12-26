import { type FormEvent, type ReactNode, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/field'
import { Sheet } from '@/components/ui/sheet'
import { Signal } from '@/components/ui/signal'
import { ApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { formatCount, formatUsd } from '@/lib/format'
import { navigate } from '@/lib/router'
import { useEstimate, useStartRun } from './api'
import { evalsPath } from './params'
import { blockedReason, suggestedBudget } from './scores'
import type { Lab, Selection } from './types'

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

interface ChoiceProps {
  label: string
  detail: ReactNode
  checked: boolean
  disabled?: boolean
  onChange: () => void
}

function Choice({ label, detail, checked, disabled, onChange }: ChoiceProps) {
  const id = useId()
  return (
    <div className="flex items-start gap-3 border-t py-2.5">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        aria-describedby={`${id}-detail`}
        className="mt-0.5 size-4 shrink-0 accent-ink"
      />
      {/* The label covers the text, so the whole row can be tapped. */}
      <label htmlFor={id} className={disabled ? 'min-w-0 flex-1 cursor-not-allowed' : 'min-w-0 flex-1 cursor-pointer'}>
        <span className="block font-semibold break-words">{label}</span>
        <span id={`${id}-detail`} className="block text-sm text-ink-muted">{detail}</span>
      </label>
    </div>
  )
}

const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id])

function Form({ lab }: { lab: Lab }) {
  const last = lab.runs[0]
  const ready = lab.candidates.filter((candidate) => candidate.ready).map(({ id }) => id)
  // Starts from the last run: repeating it is the most common wish.
  const [suites, setSuites] = useState(() => lab.suites.map(({ id }) => id).filter((id) => !last || last.suites.includes(id)))
  const [candidates, setCandidates] = useState(() => ready.filter((id) => !last || last.candidates.includes(id)))
  const [repeatsText, setRepeats] = useState(String(Math.min(last?.repeats ?? 3, lab.limits.max_repeats)))
  /** Null until edited: then it follows the estimate. */
  const [budgetText, setBudget] = useState<string | null>(null)
  const start = useStartRun()
  const reasonId = useId()

  const repeats = Number(repeatsText)
  const selectable = suites.length > 0 && candidates.length > 0 &&
    Number.isInteger(repeats) && repeats >= 1 && repeats <= lab.limits.max_repeats
  // In the order of the lab, so the same choice asks the same question.
  const key = JSON.stringify({
    suites: lab.suites.map(({ id }) => id).filter((id) => suites.includes(id)),
    candidates: lab.candidates.map(({ id }) => id).filter((id) => candidates.includes(id)),
    repeats,
  } satisfies Selection)
  const settledKey = useDebounced(key, 300)
  const settled = settledKey === key
  const { data: estimate, error, isPlaceholderData, refetch } = useEstimate(JSON.parse(settledKey) as Selection, selectable && settled)
  const current = selectable && settled && !isPlaceholderData ? estimate : undefined

  const suggested = estimate ? suggestedBudget(estimate.max_cost_usd, lab.limits.max_budget_usd) : undefined
  const budget = budgetText === null ? (suggested ?? lab.limits.max_budget_usd) : Number(budgetText)
  const blocked = blockedReason({
    running: lab.running_run_id !== null, suites: suites.length, candidates: candidates.length,
    repeats, maxRepeats: lab.limits.max_repeats, budget, maxBudget: lab.limits.max_budget_usd,
  })
  const most = current && Math.min(current.max_cost_usd, budget)
  const mayStop = current && !blocked && budget < current.max_cost_usd

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (blocked || !current) return
    start.mutate({ ...(JSON.parse(key) as Selection), budget_usd: budget }, {
      onSuccess: (run) => navigate(evalsPath({ run: run.id, view: null, new: null, compare: null, case: null })),
    })
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-6">
      <fieldset>
        <legend className="mb-1.5 font-semibold">Suites</legend>
        {lab.suites.map((suite) => (
          <Choice
            key={suite.id}
            label={suite.title}
            detail={<>{suite.description} {suite.cases} cases, version {suite.version.slice(0, 8)}.</>}
            checked={suites.includes(suite.id)}
            onChange={() => setSuites(toggle(suites, suite.id))}
          />
        ))}
      </fieldset>
      <fieldset>
        <legend className="mb-1.5 font-semibold">Candidates</legend>
        {lab.candidates.map((candidate) => (
          <Choice
            key={candidate.id}
            label={candidate.id}
            detail={
              candidate.ready
                ? `${formatUsd(candidate.input_usd_per_mtok)} in and ${formatUsd(candidate.output_usd_per_mtok)} out per million tokens`
                : 'Not available: the provider has no API key'
            }
            checked={candidates.includes(candidate.id)}
            disabled={!candidate.ready}
            onChange={() => setCandidates(toggle(candidates, candidate.id))}
          />
        ))}
        {lab.candidates.length === 0 && <p className="text-ink-muted">No models are configured.</p>}
      </fieldset>
      <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
        <Input
          label="Repeats per case"
          type="number"
          inputMode="numeric"
          min={1}
          max={lab.limits.max_repeats}
          value={repeatsText}
          onChange={(event) => setRepeats(event.target.value)}
          hint={`1 to ${lab.limits.max_repeats}. Repeats show how steady a model is. They do not narrow the intervals.`}
        />
        <Input
          label="Spending limit in dollars"
          type="number"
          inputMode="decimal"
          min={0.01}
          step="any"
          max={lab.limits.max_budget_usd}
          value={budgetText ?? (suggested === undefined ? '' : String(suggested))}
          onChange={(event) => setBudget(event.target.value)}
          hint={`At most ${formatUsd(lab.limits.max_budget_usd)}. Also counts towards the budget of team ${lab.team}.`}
        />
      </div>
      <div className="grid gap-3 border-t pt-4">
        <Button type="submit" variant="primary" disabled={blocked !== null || !current || start.isPending} aria-describedby={reasonId} className="h-auto min-h-(--control-height) justify-self-start py-1.5 text-left whitespace-normal">
          {start.isPending ? 'Starting'
            : current && typeof most === 'number' && !blocked
              ? `Run ${formatCount(current.requests)} ${current.requests === 1 ? 'request' : 'requests'}, at most ${formatUsd(most)}`
              : 'Run'}
        </Button>
        <div id={reasonId} role="status" className="text-sm text-ink-muted empty:hidden">
          {blocked ??
            (error ? null
              : !current ? 'Working out requests and cost'
              : mayStop ? `The full run could cost ${formatUsd(current.max_cost_usd)}. It stops early if it gets near your limit.`
              : null)}
        </div>
        {error && !blocked && (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <Signal state="stop">No estimate. {describeError(error).title}.</Signal>
            <Button size="sm" onClick={() => void refetch()}>Try again</Button>
          </div>
        )}
        {start.error && (
          <div role="alert">
            <Signal state="stop">
              {start.error instanceof ApiError && start.error.code === 'run_in_progress'
                ? 'Not started: another run began first.'
                : `Not started. ${describeError(start.error).title}. ${describeError(start.error).detail}`}
            </Signal>
          </div>
        )}
      </div>
    </form>
  )
}

/** What to test, on whom, how often and for how much. */
export function NewRun({ lab, open, onClose }: { lab: Lab; open: boolean; onClose: () => void }) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="New run"
      description="Every case goes to every candidate directly, without failover."
      className="lg:w-[36rem]"
    >
      <Form lab={lab} />
    </Sheet>
  )
}
