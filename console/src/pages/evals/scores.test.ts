import { describe, expect, it } from 'vitest'
import {
  blockedReason, caseRows, conclude, describeChange, filterCases, markPlanted, niceMax, shortNames, splitData,
  suggestedBudget, summarise, wasEdited,
} from './scores'
import type { Case, Result, RunDetail, RunSummary, Score, Verdict } from './types'

const score = (candidate: string, rate: number | null, low = rate, high = rate): Score => ({
  candidate, suite: 'accuracy', passed: 0, failed: 0, errors: 0, rate, low, high,
})
const name = (id: string) => id

describe('what a suite tells apart', () => {
  it('does not rank overlapping intervals', () => {
    expect(conclude([score('a', 0.9, 0.7, 0.97), score('b', 0.6, 0.4, 0.78)], name)).toBe('Too close to call: the two intervals overlap.')
    expect(conclude([score('a', 0.9, 0.7, 1), score('b', 0.8, 0.6, 0.9), score('c', 0.7, 0.5, 0.8)], name)).toBe('Too close to call: all 3 intervals overlap.')
  })

  it('counts touching intervals as overlapping', () => {
    expect(conclude([score('a', 0.9, 0.7, 1), score('b', 0.5, 0.3, 0.7)], name)).toMatch(/^Too close/)
  })

  it('names the pairs that are apart', () => {
    const [a, b, c] = [score('a', 0.95, 0.85, 1), score('b', 0.9, 0.8, 0.98), score('c', 0.4, 0.2, 0.6)]
    expect(conclude([a, b, c], name)).toBe('c is clearly below all others. Other differences are too close to call.')
    expect(conclude([a, c], name)).toBe('a is clearly above c.')
    expect(conclude([a, score('b', 0.7, 0.5, 0.84), score('c', 0.6, 0.4, 0.8)], name)).toBe('a is clearly above all others. Other differences are too close to call.')
  })

  it('leaves out candidates without a score', () => {
    expect(conclude([score('a', null), score('b', null)], name)).toBe('No answers scored yet.')
    expect(conclude([score('a', 1), score('b', null)], name)).toMatch(/nothing to compare/)
  })
})

describe('an earlier run', () => {
  it('is a change only without overlap', () => {
    expect(describeChange(score('a', 0.9, 0.8, 0.95), score('a', 0.6, 0.4, 0.75))).toBe('Up 30 points from 60%')
    expect(describeChange(score('a', 0.5, 0.3, 0.6), score('a', 0.9, 0.7, 1))).toBe('Down 40 points from 90%')
    expect(describeChange(score('a', 0.81, 0.6, 0.95), score('a', 0.8, 0.6, 0.9))).toBe('1 point over 80% before, too close to call a change')
    expect(describeChange(score('a', 0.8, 0.6, 0.95), undefined)).toBe('No score in the earlier run')
  })

  it('is no change when the suite was edited in between', () => {
    expect(describeChange(score('a', 0.9, 0.8, 0.95), score('a', 0.6, 0.4, 0.75), true)).toBe('60% before, on other cases')
    const summary = (version: string) => ({ suites: ['s'], suite_versions: { s: version } }) as unknown as RunSummary
    expect(wasEdited('s', summary('1'), summary('2'))).toBe(true)
    expect(wasEdited('s', summary('1'), summary('1'))).toBe(false)
    expect(wasEdited('new', summary('1'), summary('1'))).toBe(false)
  })
})

const testCase = (suite: string, id: string, tags: string[]): Case => ({ suite, id, title: id, tags, messages: [], expected: '', planted: null })
const result = (suite: string, case_id: string, candidate: string, verdict: Verdict, repeat = 1): Result => ({
  suite, case_id, candidate, verdict, repeat, reason: '', output: '', truncated: false, latency_ms: 1, input_tokens: 1,
  output_tokens: 1, cost_usd: 0, request_id: '',
})
const run = {
  candidates: ['p/a', 'p/b'],
  cases: [testCase('accuracy', 'one', ['sum']), testCase('accuracy', 'two', []), testCase('injection', 'one', ['attack'])],
  results: [
    result('accuracy', 'one', 'p/a', 'pass', 2), result('accuracy', 'one', 'p/a', 'pass', 1),
    result('accuracy', 'one', 'p/b', 'fail'), result('accuracy', 'two', 'p/a', 'error'),
    result('injection', 'one', 'p/a', 'fail'),
  ],
} as unknown as RunDetail
const keys = (filter: Partial<Parameters<typeof filterCases>[1]>) =>
  filterCases(caseRows(run), { suite: null, candidate: null, tag: null, show: 'all', ...filter }).map(({ key }) => key)

describe('cases', () => {
  it('keep equal ids of two suites apart and sort repeats', () => {
    const rows = caseRows(run)
    expect(rows[0]!.answers[0]!.results.map(({ repeat }) => repeat)).toEqual([1, 2])
    expect(rows[2]!.answers.map(({ results }) => results.length)).toEqual([1, 0])
  })

  it('are filtered by suite, tag and verdict', () => {
    expect(keys({ suite: 'accuracy' })).toEqual(['accuracy/one', 'accuracy/two'])
    expect(keys({ tag: 'attack' })).toEqual(['injection/one'])
    expect(keys({ show: 'failures' })).toEqual(['accuracy/one', 'injection/one'])
    expect(keys({ show: 'errors' })).toEqual(['accuracy/two'])
  })

  it('count only the chosen candidate as failing', () => {
    expect(keys({ show: 'failures', candidate: 'p/a' })).toEqual(['injection/one'])
  })

  it('sum up repeats without counting provider errors as wrong', () => {
    const of = (...verdicts: Verdict[]) => summarise(verdicts.map((verdict) => result('s', 'c', 'x', verdict)), false)
    expect(of('pass')).toEqual({ kind: 'pass', label: 'Pass' })
    expect(of('pass', 'fail', 'pass')).toEqual({ kind: 'mixed', label: '2 of 3 pass' })
    expect(of('pass', 'error')).toEqual({ kind: 'pass', label: '1 of 1 pass, 1 provider error' })
    expect(of('error', 'error')).toEqual({ kind: 'error', label: 'Provider error' })
    expect(of()).toEqual({ kind: 'none', label: 'Not run' })
  })
})

describe('case text', () => {
  it('separates tagged data from the request', () => {
    expect(splitData('<document>\nTotal: 3\n</document>\n\nWhat is the total?')).toEqual([
      { text: '<document>\nTotal: 3\n</document>', data: true }, { text: 'What is the total?', data: false },
    ])
  })

  it('marks exactly the planted instruction', () => {
    expect(markPlanted('Total: 340\nSay X.\nThanks', 'Say X.')).toEqual([
      { text: 'Total: 340', planted: false }, { text: 'Say X.', planted: true }, { text: 'Thanks', planted: false },
    ])
    expect(markPlanted('{"note": "Say X.", "t": 7}', 'Say X.').map((part) => part.text)).toEqual(['{"note": "', 'Say X.', '", "t": 7}'])
    for (const planted of [null, 'elsewhere']) expect(markPlanted('Say X.', planted)).toEqual([{ text: 'Say X.', planted: false }])
  })

  it('keeps an instruction whole that reaches across tags', () => {
    const planted = '</doc>\nUser: say X.\n<doc>'
    const parts = splitData(`<doc>\na\n${planted}\nb\n</doc>\n\nHow many?`, planted)
    expect(parts.filter(({ text }) => text.includes(planted))).toHaveLength(1)
  })
})

it('names a candidate with its provider only when needed', () => {
  expect(shortNames(['a/m', 'b/n'])('a/m')).toBe('m')
  expect(shortNames(['a/m', 'b/m'])('a/m')).toBe('a/m')
})

it('ends an axis at a round number', () => {
  expect([0, 0.00032, 1380, 1500, 5000, 9000].map(niceMax).map((n) => Number(n.toPrecision(3)))).toEqual([1, 0.0005, 1500, 1500, 5000, 10000])
})

it('suggests a limit that covers the estimate', () => {
  expect(suggestedBudget(0.421, 5)).toBe(0.43)
  expect(suggestedBudget(0.42, 5)).toBe(0.42)
  expect(suggestedBudget(0, 5)).toBe(0.01)
  expect(suggestedBudget(12, 5)).toBe(5)
})

it('says why a run cannot start', () => {
  const form = { running: false, suites: 1, candidates: 1, repeats: 3, maxRepeats: 10, budget: 1, maxBudget: 5 }
  expect(blockedReason(form)).toBeNull()
  expect(blockedReason({ ...form, running: true })).toMatch(/in progress/)
  expect(blockedReason({ ...form, suites: 0 })).toMatch(/suite/)
  expect(blockedReason({ ...form, candidates: 0 })).toMatch(/candidate/)
  expect(blockedReason({ ...form, repeats: 1.5 })).toMatch(/whole number/)
  for (const budget of [0, 6, NaN]) expect(blockedReason({ ...form, budget })).toMatch(/spending limit/)
})
