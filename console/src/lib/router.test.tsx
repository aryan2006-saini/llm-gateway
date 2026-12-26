import { act, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { Link, navigate, usePath, useSearchParam } from './router'

it('works under the /console base', () => {
  const { result } = renderHook(() => usePath())
  expect(result.current).toBe('/')
  act(() => navigate('/teams'))
  expect(location.pathname).toBe('/console/teams')
  expect(result.current).toBe('/teams')
})

it('follows the back button', async () => {
  const { result } = renderHook(() => usePath())
  act(() => navigate('/models'))
  history.back()
  await act(() => new Promise((resolve) => addEventListener('popstate', resolve, { once: true })))
  expect(result.current).toBe('/')
})

it('ignores a trailing slash', () => {
  history.replaceState(null, '', '/console/teams/')
  expect(renderHook(() => usePath()).result.current).toBe('/teams')
})

it('navigates on a plain click and leaves modified clicks to the browser', async () => {
  const user = userEvent.setup()
  render(<Link to="/teams">Teams</Link>)
  const link = screen.getByRole('link', { name: 'Teams' })
  expect(link).toHaveAttribute('href', '/console/teams')

  link.addEventListener('click', (event) => event.preventDefault(), { once: true })
  await user.keyboard('{Meta>}')
  await user.click(link)
  await user.keyboard('{/Meta}')
  expect(location.pathname).toBe('/console/')

  await user.click(link)
  expect(location.pathname).toBe('/console/teams')
})

it('keeps state in the query without touching other parameters', () => {
  history.replaceState(null, '', '/console/?team=search')
  const { result } = renderHook(() => useSearchParam('request'))
  act(() => result.current[1]('req_1'))
  expect(location.search).toBe('?team=search&request=req_1')
  expect(result.current[0]).toBe('req_1')
  act(() => result.current[1](null))
  expect(location.search).toBe('?team=search')
})
