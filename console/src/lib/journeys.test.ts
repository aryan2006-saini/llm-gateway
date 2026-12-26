import { expect, it } from 'vitest'
import { cases, request, state } from '@/test/fixtures'
import { describeRoute, journeyOf } from './journeys'

it.each([
  [cases.answered, 'openai answered'],
  [cases.failedOver, 'openai failed, then anthropic answered'],
  [cases.skippedOpenCircuit, 'openai skipped, circuit open, then anthropic answered'],
  [cases.overBudget, 'Refused by the gateway, no provider was called'],
  [cases.allFailed, 'openai skipped, circuit open, then anthropic failed, then ollama failed'],
  [cases.brokenStream, 'openai skipped, circuit open, then anthropic failed, then ollama failed'],
  [request(1, { status: 499, provider: null, attempts: [] }), 'The client left before a provider answered'],
])('derives the route from the attempts: %#', (row, text) => {
  expect(describeRoute(journeyOf(row))).toBe(text)
})

it('says when a request was pinned to one provider', () => {
  const pinned = request(1, { provider: 'ollama', attempts: [{ provider: 'ollama', model: 'x', outcome: 'ok', ms: 1 }] })
  expect(describeRoute(journeyOf(pinned), state)).toBe('Sent straight to one provider: ollama answered')
  expect(describeRoute(journeyOf(cases.failedOver), state)).not.toContain('straight')
})
