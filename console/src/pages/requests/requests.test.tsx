import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider } from '@/lib/auth'
import * as format from '@/lib/format'
import { NOW, cases, request, requests } from '@/test/fixtures'
import type { createMockGateway } from '@/test/mock-gateway'
import { signIn } from '@/test/render'
import RequestsPage from '.'
import { matches } from './results'
import { timelineOf } from './timeline'

vi.mock('@/lib/format', { spy: true })

const ALL = { team: null, model: null, provider: null, result: null }

it('finds a request under every provider that was tried', () => {
  const ids = (filter: object) => requests.filter((row) => matches(row, { ...ALL, ...filter })).map((row) => row.id)
  expect(ids({ provider: 'openai' })).toContain(cases.failedOver.id)
  expect(ids({ result: 'failed-over' })).toEqual([cases.failedOver.id, cases.skippedOpenCircuit.id])
  expect(ids({ team: 'support', result: 'refused' })).toEqual([cases.overBudget.id])
  expect(ids({ result: 'nonsense' })).toEqual([])
})

it('places tries end to end and reports the time it cannot place', () => {
  const { steps, elsewhereMs, totalMs } = timelineOf(cases.failedOver)
  expect(steps.map((step) => step.startMs)).toEqual([0, 212, 410])
  expect(steps.map((step) => step.repeated)).toEqual([false, true, false])
  expect(elsewhereMs).toBe(170)
  expect(totalMs).toBe(1490)
})

// The page

let gateway: ReturnType<typeof createMockGateway>
beforeEach(() => {
  gateway = signIn()
  const shift = Date.now() - NOW
  gateway.requests.forEach((row) => (row.at += shift))
  gateway.state.generated_at = Date.now()
})
const page = () => render(<AuthProvider><TooltipProvider><RequestsPage /></TooltipProvider></AuthProvider>)
const table = () => screen.findByRole('grid', { name: 'Requests, newest first' })
const bodyRows = async () => within(await table()).getAllByRole('row').slice(1)
const search = () => new URLSearchParams(location.search)

it('lists requests newest first', async () => {
  page()
  const rows = await bodyRows()
  expect(rows).toHaveLength(9)
  expect(rows[0]).toHaveTextContent('Client left')
  expect(rows[6]).toHaveTextContent('anthropicafter openai')
  expect(rows[6]).toHaveTextContent('Failed over')
})

it('filters by a provider and by a result, in the address', async () => {
  history.replaceState(null, '', '/console/requests?provider=anthropic')
  const user = userEvent.setup()
  page()
  expect(await bodyRows()).toHaveLength(5)
  await user.selectOptions(screen.getByLabelText('Result'), 'Failed over')
  expect(search().get('result')).toBe('failed-over')
  expect(await bodyRows()).toHaveLength(2)
  await user.click(screen.getByRole('button', { name: 'Remove filter: Provider anthropic' }))
  expect(search().has('provider')).toBe(false)
})

it('offers to clear filters that match nothing', async () => {
  history.replaceState(null, '', '/console/requests?team=billing&result=refused')
  page()
  await userEvent.click(await screen.findByRole('button', { name: 'Clear filters' }))
  expect(location.search).toBe('')
  expect(await bodyRows()).toHaveLength(9)
})

it('opens a request with its journey, its cost and IDs to copy', async () => {
  history.replaceState(null, '', `/console/requests?request=${cases.brokenStream.id}`)
  page()
  const sheet = await screen.findByRole('dialog', { name: 'Failed' })
  expect(sheet).toHaveTextContent('Stream broke off')
  const tries = within(within(sheet).getByRole('region', { name: 'Journey' })).getAllByRole('listitem')
  expect(tries.map((item) => item.textContent)).toEqual([
    'openaimock-miniSkipped, circuit open',
    'anthropicmock-swift95 msRate limited',
    'ollamamock-local2.11 sFailed',
  ])
  expect(sheet).toHaveTextContent('The mark on the scale is the first token, after 540 ms.')
  expect(sheet).toHaveTextContent('Estimated: the provider reported no usage')
  expect(within(sheet).getByRole('button', { name: 'Copy request ID' })).toBeInTheDocument()
  expect(within(sheet).getByRole('button', { name: 'Copy trace ID' })).toBeInTheDocument()
  expect(within(sheet).getByRole('link', { name: 'Show on the map' })).toHaveAttribute('href', `/console/?call=${cases.brokenStream.id}`)
  await userEvent.keyboard('{Escape}')
  expect(search().has('request')).toBe(false)
})

it('says so when the linked request is not loaded', async () => {
  history.replaceState(null, '', '/console/requests?request=req_unknown')
  page()
  expect(await screen.findByRole('dialog', { name: 'Request not found' })).toBeInTheDocument()
})

it('holds the table while paused and counts what arrives', async () => {
  const user = userEvent.setup()
  page()
  await table()
  await user.click(screen.getByRole('button', { name: 'Pause' }))
  gateway.requests.push(request(100, { at: Date.now() }))
  const resume = await screen.findByRole('button', { name: 'Resume, 1 new' }, { timeout: 2500 })
  expect(await bodyRows()).toHaveLength(9)
  await user.click(resume)
  expect(await bodyRows()).toHaveLength(10)
})

it('renders two of a thousand rows when a poll brings a new one', async () => {
  gateway.requests = Array.from({ length: 1000 }, (_, i) => request(i, { at: Date.now() - 30_000 + i }))
  page()
  await table()
  await waitFor(() => expect(screen.getByText(/Showing 100 of/)).toBeInTheDocument())
  vi.mocked(format.formatTokens).mockClear() // Called once by each table row that renders.
  gateway.requests.push(request(5000, { at: Date.now() }))
  await waitFor(() => expect(format.formatTokens).toHaveBeenCalled(), { timeout: 2500 })
  await act(() => new Promise((done) => setTimeout(done, 1200)))
  // The new row, and the one that was first and gives up the tab stop.
  expect(format.formatTokens).toHaveBeenCalledTimes(2)
})

it('explains an empty log', async () => {
  gateway.requests = []
  page()
  expect(await screen.findByText('No requests yet')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Playground' })).toBeInTheDocument()
})
