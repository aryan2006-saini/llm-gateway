import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { AuthProvider } from '@/lib/auth'
import { flowsOf, journeyOf, networkOf } from '@/lib/journeys'
import { NOW, cases, request, requests, state } from '@/test/fixtures'
import type { createMockGateway } from '@/test/mock-gateway'
import { signIn } from '@/test/render'
import TrafficPage from '.'
import { layoutStrip } from './strip'
import { tallyOf } from './tally'
import { Trains } from './trains'

it('counts requests per provider, not tries', () => {
  const { teams, providers } = tallyOf(flowsOf([cases.failedOver, cases.skippedOpenCircuit, cases.overBudget]))
  expect(providers.get('openai')).toEqual({ answered: 0, failed: 1, skipped: 1 })
  expect(providers.get('anthropic')).toEqual({ answered: 2, failed: 0, skipped: 0 })
  expect(teams.get('support')).toEqual({ requests: 1, refused: 1 })
})

it('lays a model out as a strip of stops in the order they are tried', () => {
  const strip = layoutStrip(networkOf(state, []), 'fast')
  expect(strip.stops.map((stop) => stop.provider)).toEqual(['openai', 'anthropic', 'ollama'])
  expect(strip.reach(journeyOf(cases.failedOver))).toBe(1)
  expect(strip.way(journeyOf(cases.failedOver))).toBe(`M12 14V${strip.stops[1]!.y}`)
  expect(strip.way(journeyOf(cases.overBudget))).toBeNull()
})

it('runs a pinned request beside the stops it leaves out', () => {
  const pinned = request(1, { provider: 'ollama', attempts: [{ provider: 'ollama', model: 'x', outcome: 'ok', ms: 1 }] })
  const strip = layoutStrip(networkOf(state, flowsOf([pinned])), 'fast')
  const bypass = strip.bypassOf(journeyOf(pinned))!
  expect(bypass.stop).toBe(2)
  expect(strip.stops.map((stop) => stop.width > bypass.x)).toEqual([false, false, true])
  expect(strip.reach(journeyOf(pinned))).toBe(-1)
  expect(strip.bypassOf(journeyOf(cases.failedOver))).toBeUndefined()
})

// Trains. jsdom has no SVG geometry and no Web Animations.

const animate = vi.fn(() => ({}))
Object.assign(SVGElement.prototype, { getTotalLength: () => 500, animate })

const train = (rows: typeof requests) => <svg><Trains rows={rows} now={NOW} wayOf={() => 'M0 0L500 0'} /></svg>
const arriving = (count: number, at = NOW - 700) =>
  Array.from({ length: count }, (_, i) => request(i + 50, { at: at + i, latency_ms: 10 }))

/** Plays the media query; the returned function changes it. */
function reduceMotion(matches: boolean) {
  const query = Object.assign(new EventTarget(), { matches })
  vi.stubGlobal('matchMedia', () => query)
  return (next: boolean) => act(() => {
    query.matches = next
    query.dispatchEvent(new Event('change'))
  })
}

it('sends a train per new request, none for those already there, and at most eight at once', () => {
  const { container, rerender } = render(train(requests))
  const trains = () => container.querySelectorAll('path').length
  expect(trains()).toBe(0)
  rerender(train([...requests, ...arriving(3)]))
  expect(trains()).toBe(3)
  rerender(train([...requests, ...arriving(3), ...arriving(40).slice(3)]))
  expect(trains()).toBe(8)
})

it('does not replay what happened while the tab was hidden', () => {
  const { container, rerender } = render(train(requests))
  rerender(train([...requests, ...arriving(5, NOW - 20_000)]))
  expect(container.querySelectorAll('path')).toHaveLength(0)
})

it('has no trains with reduced motion, also when that is switched on later', () => {
  const change = reduceMotion(false)
  const { container, rerender } = render(train(requests))
  rerender(train([...requests, ...arriving(2)]))
  expect(container.querySelectorAll('path')).toHaveLength(2)
  change(true)
  expect(container.querySelectorAll('path')).toHaveLength(0)
  rerender(train([...requests, ...arriving(4)]))
  expect(container.querySelectorAll('path')).toHaveLength(0)
})

// The page

let gateway: ReturnType<typeof createMockGateway>
beforeEach(() => {
  gateway = signIn()
  const shift = Date.now() - NOW
  gateway.requests.forEach((row) => (row.at += shift))
  gateway.state.generated_at = Date.now()
})
const page = () => render(<TrafficPage />, { wrapper: AuthProvider })

it('says what the figures cover and tells every route in words', async () => {
  page()
  expect(await screen.findByText('Requests that finished in the last 60 seconds.')).toBeInTheDocument()
  expect(await screen.findByRole('table', { name: /Routes taken/ })).toHaveTextContent('openai failed, then anthropic answered')
})

it('takes what was picked in the diagram along to the requests', async () => {
  page()
  await userEvent.click(await screen.findByRole('button', { name: 'anthropic, provider' }))
  expect(new URLSearchParams(location.search).get('provider')).toBe('anthropic')
  const links = screen.getAllByRole('link').map((link) => link.getAttribute('href'))
  expect(links).toContain('/console/requests?provider=anthropic')
})

it('says that requests are refused while Redis is down', async () => {
  gateway.state.limiter_available = false
  page()
  expect(await screen.findByText('Redis is unavailable, so requests are refused')).toBeInTheDocument()
})
