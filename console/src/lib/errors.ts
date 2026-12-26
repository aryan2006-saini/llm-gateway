import { ApiError, NetworkError } from './api'

export interface ErrorText {
  title: string
  detail: string
}

/** What went wrong with a call to the gateway, and what to do about it. */
export function describeError(error: unknown): ErrorText {
  if (error instanceof NetworkError) {
    return {
      title: 'The gateway is not answering',
      detail: 'Check that it is running and that you can reach it from this browser.',
    }
  }
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return {
        title: 'That key was not accepted',
        detail: 'Use the admin key from the gateway configuration. A team key does not work here.',
      }
    }
    if (error.status === 404) {
      return {
        title: 'The admin API is off',
        detail: 'This gateway has no admin key configured. Set one, restart the gateway and sign in.',
      }
    }
    if (error.code) return { title: describeErrorCode(error.code).title, detail: error.message }
    return { title: `The gateway answered ${error.status}`, detail: error.message }
  }
  return {
    title: 'The console hit a problem',
    detail: 'Reload the page. If it happens again, look at the browser console.',
  }
}

const CODES: Record<string, ErrorText> = {
  budget_exceeded: {
    title: 'Budget used up',
    detail: 'The team has spent or reserved its whole budget for this month.',
  },
  rate_limit_exceeded: {
    title: 'Over the rate limit',
    detail: 'The team sent more requests or tokens than it may in a minute.',
  },
  request_too_large: {
    title: 'Request too large',
    detail: 'It needs more tokens than the team gets in a minute, so waiting does not help.',
  },
  all_providers_failed: {
    title: 'Every provider failed',
    detail: 'No provider for this model could answer.',
  },
  limiter_unavailable: {
    title: 'Redis is unavailable',
    detail: 'The gateway cannot check budgets without Redis, so it refuses requests.',
  },
  stream_interrupted: {
    title: 'Stream broke off',
    detail: 'The provider stopped in the middle of its answer. The cost is an estimate.',
  },
  invalid_request: {
    title: 'Invalid request',
    detail: 'The request was malformed. No provider was at fault.',
  },
  model_not_found: {
    title: 'Model not available',
    detail: 'The model does not exist or the team may not use it.',
  },
}

/** Explains an `error_code` from the gateway or the request log. */
export function describeErrorCode(code: string): ErrorText {
  const known = CODES[code]
  if (known) return known
  const words = code.replaceAll('_', ' ')
  return { title: words.charAt(0).toUpperCase() + words.slice(1), detail: `Error code ${code}.` }
}
