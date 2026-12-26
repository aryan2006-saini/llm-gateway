import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ADMIN_KEY } from '@/test/fixtures'
import { createMockGateway } from '@/test/mock-gateway'
import { mockFetch, signIn } from '@/test/render'
import { App } from './app'

const enter = async (key: string) => {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('Admin key'), key)
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('sign in', () => {
  it('opens the console and keeps the key in this tab only', async () => {
    mockFetch(createMockGateway())
    render(<App />)
    await enter(`  ${ADMIN_KEY} `)
    expect(await screen.findByRole('navigation', { name: 'Pages' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Live | LLM Gateway'))
    expect(sessionStorage.getItem('gateway-console.admin-key')).toBe(ADMIN_KEY)
    expect(JSON.stringify(localStorage)).not.toContain(ADMIN_KEY)
  })

  it('explains a wrong key and stays on the form', async () => {
    mockFetch(createMockGateway())
    render(<App />)
    await enter('demo-search')
    expect(await screen.findByText(/That key was not accepted/)).toBeInTheDocument()
    expect(screen.getByLabelText('Admin key')).toBeInvalid()
    expect(sessionStorage).toHaveLength(0)
  })

  it('explains a gateway without an admin key', async () => {
    const gateway = createMockGateway()
    gateway.adminKey = null
    mockFetch(gateway)
    render(<App />)
    await enter(ADMIN_KEY)
    expect(await screen.findByText(/The admin API is off/)).toBeInTheDocument()
  })

  it('asks for a key before calling the gateway', async () => {
    const fetch = mockFetch(createMockGateway())
    render(<App />)
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(screen.getByText(/Enter the admin key/)).toBeInTheDocument()
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('session', () => {
  it('ends with a reason when the key stops working', async () => {
    const gateway = signIn()
    render(<App />)
    expect(await screen.findByText('Connected')).toBeInTheDocument()
    gateway.adminKey = 'rotated'
    expect(await screen.findByText(/That key was not accepted/, {}, { timeout: 4000 })).toBeInTheDocument()
    expect(sessionStorage).toHaveLength(0)
  })

  it('forgets the key on sign out', async () => {
    signIn()
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(screen.getByLabelText('Admin key')).toBeInTheDocument()
    expect(sessionStorage).toHaveLength(0)
  })
})

it('moves between pages, names the tab and focuses the heading', async () => {
  signIn()
  render(<App />)
  await userEvent.click(await screen.findByRole('link', { name: 'Teams' }))
  const heading = await screen.findByRole('heading', { name: 'Teams' })
  await waitFor(() => expect(heading).toHaveFocus())
  expect(document.title).toBe('Teams | LLM Gateway')
  expect(screen.getByRole('link', { name: 'Teams' })).toHaveAttribute('aria-current', 'page')
})

it('says so when an address does not exist', async () => {
  signIn()
  history.replaceState(null, '', '/console/nothing')
  render(<App />)
  expect(await screen.findByText('There is no page at this address')).toBeInTheDocument()
})

/** Plays a window of `rem` for queries like (width < 40rem). */
const windowOf = (rem: number) =>
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.assign(new EventTarget(), { matches: rem < Number(/width < (\d+)rem/.exec(query)?.[1] ?? 0) }))

const PAGES = ['Live', 'Traffic', 'Requests', 'Teams', 'Models', 'Evals', 'Playground']

it.each([[90, 'at the side'], [50, 'in a bar']])('has every page in one menu at %i rem, %s', async (rem) => {
  windowOf(rem)
  signIn()
  render(<App />)
  const nav = await screen.findByRole('navigation', { name: 'Pages' })
  expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(PAGES)
})

it('reaches every page from every page on a phone, the last ones behind More', async () => {
  windowOf(24)
  signIn()
  render(<App />)
  const user = userEvent.setup()
  const nav = await screen.findByRole('navigation', { name: 'Pages' })
  expect(screen.getAllByRole('banner')[0]).not.toContainElement(nav)
  expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(PAGES.slice(0, 4))
  const more = within(nav).getByRole('button', { name: 'More' })
  for (const name of [...PAGES.slice(1), 'Live']) {
    if (!within(nav).queryByRole('link', { name })) await user.click(more)
    await user.click(within(nav).getByRole('link', { name }))
    await waitFor(() => expect(document.title).toBe(`${name} | LLM Gateway`))
    expect(more).toHaveAttribute('aria-expanded', 'false')
  }
  await user.click(more)
  await user.keyboard('{Escape}')
  expect(more).toHaveAttribute('aria-expanded', 'false')
  expect(more).toHaveFocus()
})
