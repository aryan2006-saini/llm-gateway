import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { AuthProvider } from '@/lib/auth'
import { createMockGateway } from '@/test/mock-gateway'
import { signIn } from '@/test/render'
import TeamsPage from '.'

const show = (gateway = createMockGateway()) => {
  signIn(gateway)
  render(<TeamsPage />, { wrapper: AuthProvider })
}

/** Plays a window that is wide enough for list and detail, or not. */
const wide = (matches: boolean) =>
  vi.stubGlobal('matchMedia', () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }))

it('lists every fact by closeness and opens a team in a sheet', async () => {
  show()
  const list = await screen.findByRole('list', { name: 'Teams' })
  await within(list).findByText(/budget used up/)
  const items = within(list).getAllByRole('listitem')
  expect(items[0]).toHaveTextContent('support')
  expect(items[3]).toHaveTextContent('search')
  for (const fact of ['26%', '$1.28 of $5.00 spent', '$3.70 left, $0.0123 held', 'by month end', '571 of 600 left', '362.4K of 400K left', 'fast, smart']) {
    expect(items[3]).toHaveTextContent(fact)
  }
  expect(screen.getByText('3 near a limit')).toBeInTheDocument()

  await userEvent.click(within(list).getByRole('button', { name: 'research' }))
  expect(location.search).toBe('?team=research')
  const sheet = screen.getByRole('dialog', { name: 'research' })
  expect(within(sheet).getByRole('table', { name: 'Latest requests of research' })).toHaveTextContent('Over the rate limit')
  expect(within(sheet).getByRole('link', { name: 'Show all requests of research' })).toHaveAttribute('href', '/console/requests?team=research')

  await userEvent.keyboard('{Escape}')
  expect(location.search).toBe('')
  await waitFor(() => expect(within(list).getByRole('button', { name: 'research' })).toHaveFocus())
})

it('shows a team beside the list on wide screens, first the one closest to a limit', async () => {
  wide(true)
  show()
  expect(await screen.findByRole('region', { name: 'support' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'billing' }))
  expect(screen.getByRole('region', { name: 'billing' })).toHaveTextContent('passes the budget of $20.00')
  expect(screen.getByRole('button', { name: 'billing' })).toHaveAttribute('aria-current', 'true')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('keeps the limits in view and explains itself while Redis is down', async () => {
  const gateway = createMockGateway()
  gateway.state.limiter_available = false
  for (const team of gateway.state.teams) team.usage = null
  show(gateway)
  expect(await screen.findByText('Redis is unavailable, so usage is unknown')).toBeInTheDocument()
  expect(screen.getByText('$20.00')).toBeInTheDocument()
  expect(screen.getAllByText('requests a minute')).toHaveLength(4)
  expect(screen.queryByRole('meter')).not.toBeInTheDocument()
})

it('offers another try when nothing could be loaded', async () => {
  signIn()
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
  render(<TeamsPage />, { wrapper: AuthProvider })
  expect(await screen.findByText('The gateway is not answering')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
})
