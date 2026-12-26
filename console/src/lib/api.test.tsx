import { waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createMockGateway } from '@/test/mock-gateway'
import { ADMIN_KEY, cases, request, requests } from '@/test/fixtures'
import { mockFetch, renderSignedIn } from '@/test/render'
import { ApiError, NetworkError, getRequests, getState } from './api'
import { describeError, describeErrorCode } from './errors'
import { KEEP_REQUESTS, appendRequests, useRequests } from './queries'
import { hasFailedOver, requestSignal } from './signals'
import { teamLine, useTeamColor } from './team-color'

describe('client', () => {
  it('sends the key and reads the state', async () => {
    const fetch = mockFetch(createMockGateway())
    expect((await getState(ADMIN_KEY)).providers).toHaveLength(3)
    expect(fetch.mock.calls[0]?.[0]).toBe('/admin/state')
  })

  it('resumes after a cursor', async () => {
    const fetch = mockFetch(createMockGateway())
    const page = await getRequests(ADMIN_KEY, cases.allFailed.cursor_id)
    expect(page.requests).toEqual([cases.clientLeft])
    expect(fetch.mock.calls[0]?.[0]).toContain('limit=1000&after=')
  })

  it('turns an error body into an ApiError', async () => {
    mockFetch(createMockGateway())
    const error = await getState('wrong').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 401, code: 'invalid_api_key' })
  })

  it('survives an error page that is not JSON', async () => {
    vi.stubGlobal('fetch', async () => new Response('<h1>Bad gateway</h1>', { status: 502 }))
    await expect(getState('k')).rejects.toMatchObject({ status: 502, code: null })
  })

  it('reports a gateway that is down', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')))
    const error = await getState('k').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(NetworkError)
    expect(describeError(error).title).toBe('The gateway is not answering')
  })
})

describe('request feed', () => {
  it('drops duplicates, keeps the order and the newest rows', () => {
    const feed = appendRequests({ rows: requests, cursor: 'a' }, [cases.clientLeft, request(20)], 'b')
    expect(feed.rows).toHaveLength(requests.length + 1)
    expect(feed.rows.at(-1)?.id).toBe(request(20).id)

    const many = Array.from({ length: KEEP_REQUESTS + 5 }, (_, n) => request(n + 100))
    const full = appendRequests(feed, many, 'c')
    expect(full.rows).toHaveLength(KEEP_REQUESTS)
    expect(full.rows.at(-1)).toBe(many.at(-1))
  })

  it('returns the same feed when nothing is new', () => {
    const feed = { rows: requests, cursor: 'a' }
    expect(appendRequests(feed, [], 'a')).toBe(feed)
  })

  it('polls for new rows and catches up over several pages', async () => {
    const gateway = createMockGateway()
    const { result } = renderSignedIn(() => useRequests(), gateway)
    await waitFor(() => expect(result.current.data?.rows).toHaveLength(requests.length))

    gateway.requests.push(...Array.from({ length: 450 }, (_, n) => request(n + 100)))
    await waitFor(() => expect(result.current.data?.rows).toHaveLength(requests.length + 450), { timeout: 3000 })
  })
})

describe('signals', () => {
  it.each([
    ['answered', 'clear'],
    ['failedOver', 'caution'],
    ['skippedOpenCircuit', 'caution'],
    ['rateLimited', 'caution'],
    ['brokenStream', 'stop'],
    ['allFailed', 'stop'],
    ['clientLeft', 'off'],
  ] as const)('%s is %s', (name, signal) => expect(requestSignal(cases[name]).state).toBe(signal))

  it('does not call a retry on the same target a failover', () => {
    const [failed] = cases.failedOver.attempts
    expect(hasFailedOver({ attempts: [failed!, { ...failed!, outcome: 'ok' }] })).toBe(false)
    expect(hasFailedOver(cases.failedOver)).toBe(true)
  })

  it('explains codes it does not know', () => {
    expect(describeErrorCode('new_problem').title).toBe('New problem')
  })
})

describe('team colours', () => {
  it('follow the order of the teams and never repeat', () => {
    const lines = Array.from({ length: 12 }, (_, index) => JSON.stringify(teamLine(index)))
    expect(new Set(lines).size).toBe(12)
    expect(teamLine(12)).toEqual(teamLine(-1))
  })

  it('are the same function between polls', async () => {
    const { result, rerender } = renderSignedIn(() => useTeamColor())
    await waitFor(() => expect(result.current('support').color).toBe('var(--line-2)'))
    const before = result.current
    rerender()
    expect(result.current).toBe(before)
    expect(result.current('deleted team').color).toBe('var(--line-none)')
  })
})
