import type { GatewayState, RequestPage } from './types'

export const PAGE_SIZE = 1000
const TIMEOUT_MS = 10_000

/** The gateway answered with an error. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string | null

  constructor(status: number, code: string | null, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

/** No answer: the gateway is down, unreachable or too slow. */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super('No answer from the gateway', { cause })
    this.name = 'NetworkError'
  }
}

/** Builds an ApiError from a failed response, whatever its body looks like. */
export async function toApiError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null)
  const error = (body as { error?: { message?: unknown; code?: unknown } } | null)?.error
  return new ApiError(
    response.status,
    typeof error?.code === 'string' ? error.code : null,
    typeof error?.message === 'string' ? error.message : `The gateway answered ${response.status}.`,
  )
}

async function get<T>(path: string, key: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  try {
    const response = await fetch(path, {
      headers: { Authorization: `Bearer ${key}` },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) throw await toApiError(response)
    return (await response.json()) as T
  } catch (error) {
    if (error instanceof ApiError || signal?.aborted) throw error
    throw new NetworkError(error)
  }
}

export const getState = (key: string, signal?: AbortSignal) =>
  get<GatewayState>('/admin/state', key, signal)

export function getRequests(key: string, after?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) })
  if (after) query.set('after', after)
  return get<RequestPage>(`/admin/requests?${query}`, key, signal)
}
