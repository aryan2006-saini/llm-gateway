import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { AuthProvider } from '@/lib/auth'
import { cases } from '@/test/fixtures'
import { createMockGateway } from '@/test/mock-gateway'
import { signIn } from '@/test/render'
import ModelsPage from '.'
import { median, statsByTarget, targetKey } from './stats'

it('counts every attempt and takes the median of answered ones', () => {
  expect(median([])).toBeNull()
  expect(median([9, 1, 5])).toBe(5)
  expect(median([1, 3])).toBe(2)
  const stats = statsByTarget([cases.answered, cases.failedOver, cases.skippedOpenCircuit, { ...cases.answered, model: 'other' }])
  expect(stats.get(targetKey('fast', 'openai', 'mock-mini'))).toMatchObject({ attempts: 4, outcomes: { ok: 1, error: 2, circuit_open: 1 }, medianMs: 638 })
  expect(stats.get(targetKey('fast', 'anthropic', 'mock-swift'))?.medianMs).toBe((910 + 868) / 2)
})

const show = (gateway = createMockGateway()) => {
  signIn(gateway)
  render(<ModelsPage />, { wrapper: AuthProvider })
}

it('ties state, prices and recent attempts to each stop', async () => {
  show()
  const smart = await screen.findByRole('region', { name: 'smart' })
  const [first, second] = within(smart).getAllByRole('listitem')
  expect(first).toHaveTextContent('Tried first now')
  expect(first).toHaveTextContent('$6.00 in, $22.50 out above 200K tokens')
  expect(second).toHaveTextContent('Skipped')
  expect(second).toHaveTextContent('Circuit open, no API key')
  expect(await within(first!).findByText(/answered$/)).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Providers no model uses' })).not.toBeInTheDocument()
})

it('names providers that no model leads to', async () => {
  const gateway = createMockGateway()
  gateway.state.models = gateway.state.models.slice(1)
  show(gateway)
  expect(await screen.findByRole('region', { name: 'Providers no model uses' })).toHaveTextContent('ollama')
})

it('says that no provider is asked while Redis is down, and when nothing is configured', async () => {
  const gateway = createMockGateway()
  gateway.state = { ...gateway.state, limiter_available: false, models: [], providers: [] }
  show(gateway)
  expect(await screen.findByText('Redis is unavailable, so no provider is asked')).toBeInTheDocument()
  expect(screen.getByText('No models are configured')).toBeInTheDocument()
})
