import { expect, it } from 'vitest'
import { NOW, cases, request, requests } from '@/test/fixtures'
import { figuresOf, lastMinute } from './minute'

it('counts what finished in the last 60 seconds, by the end of the request and not its start', () => {
  const long = request(0, { at: NOW - 70_000, latency_ms: 20_000 })
  const old = request(1, { at: NOW - 70_000, latency_ms: 500 })
  expect(lastMinute([old, long], NOW)).toEqual({ rows: [long], coversMs: 60_000 })
})

it('says how much it covers when the feed is cut off inside the minute', () => {
  const feed = Array.from({ length: 1000 }, (_, i) => request(i, { at: NOW - 20_000 + i * 20, latency_ms: 0 }))
  expect(lastMinute(feed, NOW).coversMs).toBe(20_000)
})

it('keeps refusals and clients that left out of the failures, and takes p95 from answers only', () => {
  expect(figuresOf(requests)).toMatchObject({ requests: 9, failedOver: 2, refused: 2, failed: 2, answered: 4, p95Ms: 4120 })
  expect(figuresOf([cases.rateLimited]).p95Ms).toBeNull()
})
