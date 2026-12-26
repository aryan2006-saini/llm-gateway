import { useQuery, useQueryClient } from '@tanstack/react-query'
import { PAGE_SIZE, getRequests, getState } from './api'
import { useAdminKey } from './auth'
import { REQUESTS_KEY, STATE_KEY } from './query-keys'
import type { RequestRow } from './types'

const STATE_EVERY_MS = 2000
const REQUESTS_EVERY_MS = 1000
export const KEEP_REQUESTS = 1000

// Polling stops while the tab is hidden and catches up when it is shown (TanStack Query default).

/** Providers, models, teams and their limits. Refreshed every two seconds. */
export function useGatewayState() {
  const key = useAdminKey()
  return useQuery({
    queryKey: STATE_KEY,
    queryFn: ({ signal }) => getState(key, signal),
    refetchInterval: STATE_EVERY_MS,
  })
}

export interface RequestFeed {
  /** Oldest first, at most KEEP_REQUESTS. */
  rows: RequestRow[]
  cursor: string | undefined
}

/** Adds new rows to the feed. Returns the same feed when nothing is new, so nothing re-renders. */
export function appendRequests(feed: RequestFeed, rows: RequestRow[], cursor: string): RequestFeed {
  const seen = new Set(feed.rows.map((row) => row.cursor_id))
  const fresh = rows.filter((row) => !seen.has(row.cursor_id) && seen.add(row.cursor_id))
  if (fresh.length === 0 && cursor === feed.cursor) return feed
  return { rows: [...feed.rows, ...fresh].slice(-KEEP_REQUESTS), cursor }
}

/** The latest finished requests, oldest first. Shared by all pages and kept between them. */
export function useRequests() {
  const key = useAdminKey()
  const client = useQueryClient()
  return useQuery({
    queryKey: REQUESTS_KEY,
    queryFn: async ({ signal }) => {
      let feed = client.getQueryData<RequestFeed>(REQUESTS_KEY) ?? { rows: [], cursor: undefined }
      // After a pause there can be several pages to catch up on.
      for (let page = 0; page < KEEP_REQUESTS / PAGE_SIZE; page++) {
        const resumed = feed.cursor !== undefined
        const { requests, cursor } = await getRequests(key, feed.cursor, signal)
        feed = appendRequests(feed, requests, cursor)
        if (!resumed || requests.length < PAGE_SIZE) break
      }
      return feed
    },
    refetchInterval: REQUESTS_EVERY_MS,
    structuralSharing: false, // appendRequests keeps identity; comparing 1000 rows is waste.
  })
}
