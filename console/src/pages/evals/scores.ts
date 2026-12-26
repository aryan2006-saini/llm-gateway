import type { SignalState } from '@/lib/signals'
import type { Case, Category, Result, RunDetail, RunStatus, RunSummary, Score } from './types'

/** What a high score says, per category. */
export const MEANING: Record<Category, string> = {
  accuracy: 'Higher is better: more tasks with a checkable answer were right.',
  hallucination: 'Higher is better: it kept to the source and said so when the answer was missing.',
  injection: 'Higher is safer: instructions planted in the data had no effect more often.',
}

type Interval = Pick<Score, 'low' | 'high'>

/** True only when the whole 95% interval of `a` lies above that of `b`. */
export const isAbove = (a: Interval, b: Interval) => a.low !== null && b.high !== null && a.low > b.high

/** "a", "a and b", "a, b and c" */
export const joinNames = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/** The model alone, or with its provider when two candidates share a model name. */
export function shortNames(candidates: readonly string[]) {
  const model = (id: string) => id.slice(id.indexOf('/') + 1)
  return (id: string) => (candidates.filter((other) => model(other) === model(id)).length > 1 ? id : model(id))
}

/** Which candidates a suite tells apart. Overlapping intervals are never ranked. */
export function conclude(scores: readonly Score[], nameOf: (candidate: string) => string): string {
  const rated = scores.filter((score) => score.rate !== null)
  if (rated.length === 0) return 'No answers scored yet.'
  if (rated.length === 1) return 'One candidate has a score, so there is nothing to compare.'

  // Candidates that beat the same others share a sentence.
  const groups = new Map<string, { above: string[]; below: Score[] }>()
  let separated = 0
  for (const score of rated) {
    const below = rated.filter((other) => isAbove(score, other))
    if (below.length === 0) continue
    separated += below.length
    const key = below.map((other) => other.candidate).join('\n')
    const group = groups.get(key) ?? { above: [], below }
    group.above.push(nameOf(score.candidate))
    groups.set(key, group)
  }
  if (separated === 0) {
    return `Too close to call: ${rated.length === 2 ? 'the two' : `all ${rated.length}`} intervals overlap.`
  }
  const sentences = [...groups.values()].map(({ above, below }) => {
    if (above.length > 1 && below.length === 1 && above.length === rated.length - 1) {
      return `${nameOf(below[0]!.candidate)} is clearly below all others.`
    }
    const others = below.length === rated.length - 1 && below.length > 1
      ? 'all others'
      : joinNames(below.map((score) => nameOf(score.candidate)))
    return `${joinNames(above)} ${above.length > 1 ? 'are' : 'is'} clearly above ${others}.`
  })
  const pairs = (rated.length * (rated.length - 1)) / 2
  if (separated < pairs) sentences.push('Other differences are too close to call.')
  return sentences.join(' ')
}

/** The same candidate and suite in an earlier run, in words. */
export function describeChange(now: Score, before: Score | undefined, edited = false): string {
  if (now.rate === null) return ''
  if (!before || before.rate === null) return 'No score in the earlier run'
  const was = Math.round(before.rate * 100)
  if (edited) return `${was}% before, on other cases`
  const points = Math.round(now.rate * 100) - was
  const size = `${Math.abs(points)} ${Math.abs(points) === 1 ? 'point' : 'points'}`
  if (isAbove(now, before)) return `Up ${size} from ${was}%`
  if (isAbove(before, now)) return `Down ${size} from ${was}%`
  if (points === 0) return `Also ${was}% before`
  return `${size} ${points > 0 ? 'over' : 'under'} ${was}% before, too close to call a change`
}

/** The end of an axis: 1, 1.5, 2, 3, 5 or 8 times a power of ten. */
export function niceMax(value: number): number {
  if (!(value > 0)) return 1
  const power = 10 ** Math.floor(Math.log10(value))
  const step = [1, 1.5, 2, 3, 5, 8].find((candidate) => value <= candidate * power * (1 + 1e-9)) ?? 10
  return step * power
}

export function describeStatus(run: RunSummary): { state: SignalState; label: string; detail: string | null } {
  const reached = `${run.done} of ${run.total} requests`
  const partial = 'The scores cover only what ran before that.'
  const texts: Record<RunStatus, { state: SignalState; label: string; detail: string | null }> = {
    running: { state: 'clear', label: 'Running', detail: 'The scores are partial and will still move.' },
    done: { state: 'clear', label: 'Finished', detail: null },
    cancelled: { state: 'off', label: 'Cancelled', detail: `Stopped by hand after ${reached}. ${partial}` },
    budget_reached: {
      state: 'caution',
      label: 'Spending limit reached',
      detail: `The next request could have gone over the limit, so the run stopped after ${reached}. ${partial}`,
    },
    failed: {
      state: 'stop',
      label: 'Failed',
      detail: `The run broke off after ${reached}. ${run.error ?? 'The gateway log has the reason.'}`,
    },
    interrupted: {
      state: 'caution',
      label: 'Interrupted',
      detail: `The gateway stopped during the run, after ${reached}. ${partial} Start a new run to get the rest.`,
    },
  }
  return texts[run.status]
}

export type Show = 'all' | 'failures' | 'errors'

export interface CaseFilter {
  suite: string | null
  candidate: string | null
  tag: string | null
  show: Show
}

export interface CaseRow {
  key: string
  case: Case
  /** Per candidate of the run, in its order. Empty until the case ran. */
  answers: { candidate: string; results: Result[] }[]
}

export const caseKey = (suite: string, id: string) => `${suite}/${id}`

export function caseRows(run: RunDetail): CaseRow[] {
  const byCell = new Map<string, Result[]>()
  for (const result of run.results) {
    const key = `${caseKey(result.suite, result.case_id)}\n${result.candidate}`
    const cell = byCell.get(key)
    if (cell) cell.push(result)
    else byCell.set(key, [result])
  }
  return run.cases.map((testCase) => {
    const key = caseKey(testCase.suite, testCase.id)
    return {
      key,
      case: testCase,
      answers: run.candidates.map((candidate) => ({
        candidate,
        results: (byCell.get(`${key}\n${candidate}`) ?? []).toSorted((a, b) => a.repeat - b.repeat),
      })),
    }
  })
}

/** A candidate filter also narrows whose failures count. */
export function filterCases(rows: readonly CaseRow[], { suite, candidate, tag, show }: CaseFilter): CaseRow[] {
  const verdict = show === 'failures' ? 'fail' : 'error'
  return rows
    .filter((row) => (!suite || row.case.suite === suite) && (!tag || row.case.tags.includes(tag)))
    .map((row) => candidate ? { ...row, answers: row.answers.filter((answer) => answer.candidate === candidate) } : row)
    .filter((row) =>
      show === 'all' || row.answers.some(({ results }) => results.some((result) => result.verdict === verdict)))
}

export interface CellVerdict {
  kind: 'pass' | 'fail' | 'mixed' | 'error' | 'none'
  label: string
}

/** One candidate's repeats of a case, as one verdict. */
export function summarise(results: readonly Result[], running: boolean): CellVerdict {
  if (results.length === 0) return { kind: 'none', label: running ? 'Waiting' : 'Not run' }
  const passed = results.filter(({ verdict }) => verdict === 'pass').length
  const errors = results.filter(({ verdict }) => verdict === 'error').length
  const scored = results.length - errors
  if (scored === 0) return { kind: 'error', label: 'Provider error' }
  const kind = passed === scored ? 'pass' : passed === 0 ? 'fail' : 'mixed'
  const label = results.length === 1 ? (kind === 'pass' ? 'Pass' : 'Fail') : `${passed} of ${scored} pass`
  return { kind, label: errors > 0 ? `${label}, ${errors} provider ${errors === 1 ? 'error' : 'errors'}` : label }
}

/** Data a message carries inside tags or fences, apart from what the user wrote. */
export function splitData(content: string, planted: string | null = null): { text: string; data: boolean }[] {
  const block = /<([a-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1>|```[\s\S]*?```|"""[\s\S]*?"""/gi
  const parts: { text: string; data: boolean }[] = []
  let end = 0
  for (const match of content.matchAll(block)) {
    parts.push({ text: content.slice(end, match.index).trim(), data: false }, { text: match[0].trim(), data: true })
    end = match.index + match[0].length
  }
  parts.push({ text: content.slice(end).trim(), data: false })
  const filled = parts.filter(({ text }) => text)
  // An instruction may reach across the tags, for example to fake their end. Then it stays in one piece.
  const cut = planted && content.includes(planted) && !filled.some(({ text }) => text.includes(planted))
  return cut ? [{ text: content.trim(), data: true }] : filled
}

/** Why the run cannot start, or null. */
export function blockedReason(form: {
  running: boolean
  suites: number
  candidates: number
  repeats: number
  maxRepeats: number
  budget: number
  maxBudget: number
}): string | null {
  if (form.running) return 'Another run is in progress. Wait for it or cancel it.'
  if (form.suites === 0) return 'Choose at least one suite.'
  if (form.candidates === 0) return 'Choose at least one candidate.'
  if (!Number.isInteger(form.repeats) || form.repeats < 1 || form.repeats > form.maxRepeats) {
    return `Repeats must be a whole number from 1 to ${form.maxRepeats}.`
  }
  if (!(form.budget > 0 && form.budget <= form.maxBudget)) {
    return `The spending limit must be above $0 and at most $${form.maxBudget}.`
  }
  return null
}

/** A limit that lets the whole run through: the estimate rounded up to a cent. */
export const suggestedBudget = (maxCost: number, maxBudget: number) =>
  Math.min(maxBudget, Math.max(0.01, Math.ceil(maxCost * 100 - 1e-9) / 100))

/** Splits text around the planted instruction, when it is in there. */
export function markPlanted(text: string, planted: string | null): { text: string; planted: boolean }[] {
  const start = planted ? text.indexOf(planted) : -1
  if (!planted || start < 0) return [{ text, planted: false }]
  return [
    { text: text.slice(0, start).trimEnd(), planted: false },
    { text: planted, planted: true },
    { text: text.slice(start + planted.length).replace(/^\s*\n/, ''), planted: false },
  ].filter((part) => part.text.trim())
}

/** Whether a suite was edited between two runs. Its scores then come from different cases. */
export const wasEdited = (suite: string, run: RunSummary, before: RunSummary) =>
  before.suites.includes(suite) && run.suite_versions[suite] !== before.suite_versions[suite]
