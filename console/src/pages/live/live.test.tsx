import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { AuthProvider } from '@/lib/auth'
import { NOW, cases, request } from '@/test/fixtures'
import type { createMockGateway } from '@/test/mock-gateway'
import { signIn } from '@/test/render'
import LivePage from '.'
import { roadsOf, spotsOf } from './roads'
import { headline, placeOf, stepsOf } from './steps'

const tell = (row: Parameters<typeof stepsOf>[0]) => {
  const steps = stepsOf(row)
  return { steps, places: steps.map(({ place }) => place), end: headline(row, steps, steps.length - 1), reply: steps.at(-1)!.wire }
}

describe('the steps of a call', () => {
  it('go from the app through every try and back', () => {
    const { steps, places, end, reply } = tell(cases.failedOver)
    expect(places).toEqual(['app', 'gateway', 'store', 'provider:openai', 'provider:openai', 'provider:anthropic', 'store', 'app'])
    expect(steps[4]!.title).toMatch(/again$/)
    expect(end).toBe('Rerouted to anthropic.')
    expect(reply).toContain('x-gateway-provider: anthropic')
    expect(reply).toContain('x-gateway-failed-providers: openai')
  })

  it('end at Redis when the gateway refuses, without a provider', () => {
    const { places, end, reply } = tell(cases.overBudget)
    expect(places).toEqual(['app', 'gateway', 'store', 'app'])
    expect(end).toBe('Stopped at the budget.')
    expect(reply).toContain('x-should-retry: false')
    expect(tell(cases.rateLimited).reply).not.toContain('x-should-retry')
  })

  it.each([
    [cases.answered, 'Straight through to openai.'],
    [cases.skippedOpenCircuit, 'Rerouted to anthropic.'],
    [cases.allFailed, 'No provider could answer.'],
    [cases.brokenStream, 'ollama broke off.'],
    [request(1, { status: 499, provider: null, attempts: [], error_code: null, cost_usd: 0 }), 'The app left early.'],
  ])('are summed up in the headline: %#', (row, text) => {
    expect(tell(row).end).toBe(text)
  })

  it('do not give the ending away before it happens', () => {
    const steps = stepsOf(cases.failedOver)
    expect(headline(cases.failedOver, steps, 2)).toBe('Looking for a provider.')
    expect(headline(cases.failedOver, steps, 3)).toBe(`${steps[3]!.title}.`)
  })
})

describe('the roads', () => {
  const providers = ['openai', 'anthropic', 'ollama']
  it('light up as the call gets there', () => {
    const steps = stepsOf(cases.failedOver)
    const tones = (index: number) =>
      Object.fromEntries(roadsOf(spotsOf(providers, 700, 500), steps, index, false).map(({ to, tone }) => [to, tone]))
    expect(tones(0)).toMatchObject({ app: 'idle', [placeOf('openai')]: 'idle' })
    expect(tones(3)).toMatchObject({ app: 'open', store: 'open', [placeOf('openai')]: 'stop', [placeOf('anthropic')]: 'idle' })
    const [skipped] = roadsOf(spotsOf(providers, 700, 500), stepsOf(cases.skippedOpenCircuit), 9, false).filter((road) => road.skipped)
    expect(skipped).toMatchObject({ to: placeOf('openai'), tone: 'stop' })
    expect(tones(7)).toMatchObject({ [placeOf('anthropic')]: 'clear', [placeOf('ollama')]: 'idle' })
  })

  it.each([[320, 1], [320, 4], [700, 1], [1200, 6]])('keep every place on a map of %i px with %i providers', (width, count) => {
    for (const { x, y } of spotsOf(Array.from({ length: count }, (_, i) => `p${i}`), width, 480)) {
      expect(x).toBeGreaterThanOrEqual(30)
      expect(x).toBeLessThanOrEqual(width - 30)
      expect(y).toBeGreaterThanOrEqual(30)
      expect(y).toBeLessThanOrEqual(480 - 70)
    }
  })
})

describe('the page', () => {
  let gateway: ReturnType<typeof createMockGateway>
  beforeEach(() => {
    gateway = signIn()
    const shift = Date.now() - NOW
    gateway.requests.forEach((row) => (row.at += shift))
    gateway.state.generated_at = Date.now()
  })
  const page = () => render(<LivePage />, { wrapper: AuthProvider })
  const title = () => screen.getByRole('heading', { level: 1 })

  it('shows the newest call and follows the next one', async () => {
    gateway.requests = [cases.answered]
    page()
    expect(await screen.findByText('Straight through to openai.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Following live' })).toHaveAttribute('aria-pressed', 'true')
    // Nothing of this kind is on the map, so the first one does not have to wait its turn.
    await userEvent.click(screen.getByRole('button', { name: 'Refused' }))
    expect(screen.getByText('No request was refused lately')).toBeInTheDocument()
    gateway.requests.push({ ...cases.overBudget, at: Date.now() })
    await waitFor(() => expect(title()).toHaveTextContent('Stopped at the budget.'), { timeout: 2500 })
  })

  it('holds the call in the address once the reader steps through it', async () => {
    const user = userEvent.setup()
    page()
    await user.click(await screen.findByRole('button', { name: 'Rerouted' }))
    expect(title()).toHaveTextContent('Rerouted to anthropic.')
    const panel = screen.getByRole('complementary', { name: 'This step' })
    const total = Number(/of (\d+)/.exec(panel.textContent)![1])
    await user.click(screen.getByRole('button', { name: 'Step back' }))
    expect(panel).toHaveTextContent(`Step ${total - 1} of ${total}`)
    expect(location.search).toMatch(/^\?call=req_/)
    await user.click(screen.getByRole('button', { name: /^Gateway/ }))
    expect(panel).toHaveTextContent('Step 2 of')
    await user.click(screen.getByRole('button', { name: 'Follow live' }))
    expect(location.search).toBe('')
  })

  it('opens a linked call, and plays it from the start', async () => {
    history.replaceState(null, '', `/console/?call=${cases.failedOver.id}`)
    page()
    const panel = await screen.findByRole('complementary', { name: 'This step' })
    expect(within(panel).getByRole('link', { name: 'Open in Requests' })).toHaveAttribute('href', `/console/requests?request=${cases.failedOver.id}`)
    await userEvent.click(screen.getByRole('button', { name: 'Play the call' }))
    expect(panel).toHaveTextContent('Step 1 of 8')
    await act(() => new Promise((done) => setTimeout(done, 1200)))
    expect(panel).toHaveTextContent('Step 2 of 8')
  })

  it('says so when a linked call is gone', async () => {
    history.replaceState(null, '', '/console/?call=req_unknown')
    page()
    await userEvent.click(await screen.findByRole('button', { name: 'Follow live calls' }))
    expect(await screen.findByRole('complementary', { name: 'This step' })).toBeInTheDocument()
  })

  it('invites to the Playground while the log is empty', async () => {
    gateway.requests = []
    page()
    expect(await screen.findByText('No requests yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Playground' })).toBeInTheDocument()
  })
})
