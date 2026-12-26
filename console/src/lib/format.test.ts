import { describe, expect, it } from 'vitest'
import { formatAgo, formatMs, formatShare, formatTokens, formatUsd } from './format'

describe('formatUsd', () => {
  it.each([
    [0, '$0'],
    [0.0000002, '<$0.000001'],
    [0.0000227, '$0.000023'],
    [0.0001386, '$0.000139'],
    [0.05, '$0.05'],
    [0.5, '$0.50'],
    [0.01607, '$0.0161'],
    [0.9999, '$1.00'],
    [1.284, '$1.28'],
    [1234.5, '$1,234.50'],
    [-0.2, '\u2212$0.20'],
  ])('%d is %s', (usd, text) => expect(formatUsd(usd)).toBe(text))
})

it.each([
  [0.42, '0.4 ms'],
  [9.96, '10 ms'],
  [640.4, '640 ms'],
  [999.7, '1.00 s'],
  [4120, '4.12 s'],
  [59_996, '1 min 0 s'],
  [125_000, '2 min 5 s'],
])('formatMs(%d) is %s', (ms, text) => expect(formatMs(ms)).toBe(text))

it.each([
  [0, 'now'],
  [-500, 'now'],
  [12_000, '12 s ago'],
  [190_000, '3 min ago'],
  [7_300_000, '2 h ago'],
  [400_000_000, '4 d ago'],
])('formatAgo after %d ms is %s', (age, text) => expect(formatAgo(1_000_000_000, 1_000_000_000 + age)).toBe(text))

it('shortens only large token counts', () => {
  expect([9999, 12_340, 1_200_000].map(formatTokens)).toEqual(['9,999', '12.3K', '1.2M'])
})

it('never rounds a share to a false 0% or 100%', () => {
  expect([0, 0.004, 0.42, 0.996, 1].map(formatShare)).toEqual(['0%', '<1%', '42%', '>99%', '100%'])
})
