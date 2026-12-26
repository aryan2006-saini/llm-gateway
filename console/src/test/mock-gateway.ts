import type { GatewayState, RequestRow } from '@/lib/types'
import { ADMIN_KEY, requests as fixtureRequests, state as fixtureState } from './fixtures.ts'

const json = (body: unknown, status = 200) => Response.json(body, { status })

export const errorResponse = (status: number, code: string, message: string) =>
  json({ error: { message, type: code, param: null, code } }, status)

/** The admin API over fixtures, for tests and for `npm run dev:mock`. Change `state` and `requests` freely. */
export function createMockGateway() {
  const gateway = {
    /** Null plays a gateway without an admin key. */
    adminKey: ADMIN_KEY as string | null,
    state: structuredClone(fixtureState) as GatewayState,
    requests: structuredClone(fixtureRequests) as RequestRow[],

    handle(request: Request): Response {
      const url = new URL(request.url)
      if (gateway.adminKey === null) return errorResponse(404, 'not_found', 'Not found.')
      if (request.headers.get('authorization') !== `Bearer ${gateway.adminKey}`) {
        return errorResponse(401, 'invalid_api_key', 'Invalid admin key.')
      }
      if (url.pathname === '/admin/state') return json(gateway.state)
      if (url.pathname === '/admin/requests') {
        const limit = Number(url.searchParams.get('limit') ?? 200)
        const after = url.searchParams.get('after')
        const index = gateway.requests.findIndex((row) => row.cursor_id === after)
        const page = after
          ? gateway.requests.slice(index + 1, index + 1 + limit)
          : gateway.requests.slice(-limit)
        return json({ requests: page, cursor: page.at(-1)?.cursor_id ?? after ?? '0-0' })
      }
      return errorResponse(404, 'not_found', 'Not found.')
    },
  }
  return gateway
}
