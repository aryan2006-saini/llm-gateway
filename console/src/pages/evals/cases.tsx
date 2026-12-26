import { Check, Minus } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/field'
import { Lamp } from '@/components/ui/signal'
import { EmptyState } from '@/components/ui/states'
import { cn } from '@/lib/cn'
import { navigate, useSearchParam } from '@/lib/router'
import { CaseSheet } from './case-sheet'
import { evalsPath } from './params'
import { type CellVerdict, type Show, caseRows, filterCases, shortNames, summarise } from './scores'
import type { RunDetail, Suite } from './types'

/** Only what needs a look gets a lamp. */
export function VerdictLabel({ kind, label }: CellVerdict) {
  const mark = {
    pass: <Check aria-hidden className="size-3.5 shrink-0 text-ink-muted" />,
    fail: <Lamp state="stop" />,
    mixed: <Lamp state="caution" />,
    error: <Lamp state="off" />,
    none: <Minus aria-hidden className="size-3.5 shrink-0 text-ink-muted" />,
  }[kind]
  return (
    <span className="inline-flex items-start gap-1.5 text-left">
      <span className="flex h-[1lh] items-center">{mark}</span>
      <span className={kind === 'pass' || kind === 'none' ? 'text-ink-muted' : undefined}>{label}</span>
    </span>
  )
}

const SHOWS: { value: Show; label: string }[] = [
  { value: 'all', label: 'All verdicts' },
  { value: 'failures', label: 'Only failures' },
  { value: 'errors', label: 'Only provider errors' },
]
const NO_FILTER = { suite: null, candidate: null, tag: null, show: null }

/** Every case with the verdict per candidate. A case opens with its messages and answers. */
export function Cases({ run, suites }: { run: RunDetail; suites: readonly Suite[] }) {
  const [suite] = useSearchParam('suite')
  const [candidate, setCandidate] = useSearchParam('candidate')
  const [tag, setTag] = useSearchParam('tag')
  const [showParam, setShow] = useSearchParam('show')
  const [open, setOpen] = useSearchParam('case')
  const show = SHOWS.find(({ value }) => value === showParam)?.value ?? 'all'

  const titleOf = (id: string) => suites.find((entry) => entry.id === id)?.title ?? id
  const nameOf = shortNames(run.candidates)
  const rows = useMemo(() => caseRows(run), [run])
  const filtered = useMemo(
    () => filterCases(rows, { suite, candidate, tag, show }),
    [rows, suite, candidate, tag, show],
  )
  const tags = useMemo(
    () => [...new Set(run.cases.filter((entry) => !suite || entry.suite === suite).flatMap((entry) => entry.tags))].sort(),
    [run, suite],
  )
  const columns = candidate ? [candidate] : run.candidates
  const running = run.status === 'running'
  const opened = rows.find(({ key }) => key === open)
  const position = filtered.findIndex(({ key }) => key === open)
  // Names beside every verdict until the columns fit.
  const wide = columns.length <= 5

  return (
    <div className="@container">
      <div className="grid grid-cols-2 gap-3 border-b px-5 max-sm:px-4 pt-1 pb-4 @4xl:grid-cols-4">
        <Select
          label="Suite"
          value={suite ?? ''}
          onValueChange={(value) => navigate(evalsPath({ suite: value || null, tag: null }), { replace: true })}
          options={[{ value: '', label: 'All suites' }, ...run.suites.map((id) => ({ value: id, label: titleOf(id) }))]}
        />
        <Select
          label="Candidate"
          value={candidate ?? ''}
          onValueChange={(value) => setCandidate(value || null)}
          options={[{ value: '', label: 'All candidates' }, ...run.candidates.map((id) => ({ value: id, label: id }))]}
        />
        <Select
          label="Tag"
          value={tag ?? ''}
          onValueChange={(value) => setTag(value || null)}
          options={[{ value: '', label: 'All tags' }, ...tags.map((value) => ({ value, label: value }))]}
        />
        <Select
          label="Show"
          value={show}
          onValueChange={(value) => setShow(value === 'all' ? null : value)}
          options={SHOWS}
        />
      </div>
      <p role="status" className="px-5 max-sm:px-4 py-2 text-sm text-ink-muted">
        {filtered.length} of {rows.length} cases
      </p>
      <div
        style={{ '--columns': columns.length } as React.CSSProperties}
        className="[--matrix:minmax(14rem,2fr)_repeat(var(--columns),minmax(7rem,1fr))]"
      >
        {wide && filtered.length > 0 && (
          <div
            aria-hidden
            className="hidden gap-x-4 border-y bg-surface-sunken px-5 max-sm:px-4 py-1.5 text-sm text-ink-muted @4xl:grid @4xl:grid-cols-(--matrix)"
          >
            <span>Case</span>
            {columns.map((id) => <span key={id} className="break-words">{nameOf(id)}</span>)}
          </div>
        )}
        <ul>
          {filtered.map((row) => (
            <li key={row.key} className={cn('border-t', wide && '@4xl:first:border-t-0')}>
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => setOpen(row.key, { push: true })}
                className={cn(
                  'grid w-full gap-x-4 gap-y-2 px-5 max-sm:px-4 py-2.5 text-left text-sm hover:bg-surface-hover focus-visible:-outline-offset-2',
                  wide && '@4xl:grid-cols-(--matrix) @4xl:items-center',
                )}
              >
                <span className="min-w-0">
                  <span className="block text-base font-semibold">{row.case.title}</span>
                  <span className="text-ink-muted">
                    {titleOf(row.case.suite)}
                    {row.case.tags.length > 0 && <> ({row.case.tags.join(', ')})</>}
                  </span>
                </span>
                <span className={cn('grid gap-x-6 gap-y-1 @md:grid-cols-2', wide && '@4xl:contents')}>
                  {row.answers.map(({ candidate: id, results }) => (
                    <span key={id} className="flex min-w-0 justify-between gap-x-3">
                      <span className={cn('min-w-0 break-words', wide && '@4xl:sr-only')}>{nameOf(id)}<span className="sr-only">: </span></span>
                      <VerdictLabel {...summarise(results, running)} />
                    </span>
                  ))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {filtered.length === 0 && (
        <EmptyState
          title={rows.length === 0 ? 'This run has no cases' : 'No case matches these filters'}
          action={rows.length > 0 && (
            <Button onClick={() => navigate(evalsPath(NO_FILTER), { replace: true })}>Clear filters</Button>
          )}
        >
          {rows.length > 0 && show === 'failures' && 'No scored answer failed here.'}
        </EmptyState>
      )}
      <CaseSheet
        row={opened}
        suite={suites.find(({ id }) => id === opened?.case.suite)}
        running={running}
        onClose={() => setOpen(null)}
        previous={position > 0 ? () => setOpen(filtered[position - 1]!.key) : undefined}
        next={position >= 0 && position < filtered.length - 1 ? () => setOpen(filtered[position + 1]!.key) : undefined}
      />
    </div>
  )
}
