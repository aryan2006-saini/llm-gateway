import { describeErrorCode } from '@/lib/errors'
import { formatCount, formatMs, formatUsd } from '@/lib/format'
import { isRefused } from '@/lib/minute'
import { OUTCOME_SIGNAL, hasFailedOver } from '@/lib/signals'
import type { Attempt, RequestRow } from '@/lib/types'

/** Where on the map a step happens. A provider is named by itself. */
export type Place = 'app' | 'gateway' | 'store' | `provider:${string}`
export const placeOf = (provider: string): Place => `provider:${provider}`

export interface Step {
  id: string
  place: Place
  title: string
  text: string
  /** What went over the wire, or was worked out, as far as the request log tells. */
  wire: string
  tone?: 'clear' | 'stop'
  /** The provider was passed over: nothing was sent to it. */
  skipped?: boolean
}

/** Providers that were tried and did not answer, each once, like the x-gateway-failed-providers header. */
const failedOf = (attempts: readonly Attempt[]) =>
  [...new Set(attempts.filter(({ outcome }) => outcome !== 'ok').map(({ provider }) => provider))]

const lines = (...parts: (string | false | null)[]) => parts.filter(Boolean).join('\n')

function attemptStep(row: RequestRow, attempt: Attempt, index: number): Step {
  const { provider, model, outcome, ms } = attempt
  const again = row.attempts[index - 1]?.provider === provider
  const next = row.attempts[index + 1]
  const base = { id: `attempt ${index}`, place: placeOf(provider), wire: `provider: ${provider}\nmodel: ${model}\n\n${OUTCOME_SIGNAL[outcome].label.toLowerCase()}` }
  const after = next
    ? next.provider === provider ? 'The gateway waits briefly and tries again.' : `Nothing has reached the app yet, so ${next.provider} can take over.`
    : row.error_code === 'stream_interrupted' ? 'Part of the answer had already gone out, so nobody can take over.' : 'There is nobody left to ask.'
  if (outcome === 'circuit_open') {
    return { ...base, tone: 'stop', skipped: true, title: `${provider} is skipped`, text: `It failed too often just now, so its circuit is open. No time is lost on it. ${after}` }
  }
  base.wire += ` after ${formatMs(ms)}`
  if (outcome === 'ok') {
    const left = row.status === 499
    return {
      ...base, tone: left ? undefined : 'clear',
      title: left ? `${provider} was answering` : `${provider} answers`,
      text: left ? 'The app closed the connection before the answer was complete.' : `It took ${formatMs(ms)}. The app does not notice which provider it was.`,
    }
  }
  const how = { error: 'fails', timeout: 'takes too long', rate_limited: 'has no capacity' }[outcome]
  return { ...base, tone: 'stop', title: `${provider} ${how}${again ? ' again' : ''}`, text: `${formatMs(ms)} gone. ${after}` }
}

/** One finished request, told in the order in which things happened to it. */
export function stepsOf(row: RequestRow): Step[] {
  const steps: Step[] = [
    {
      id: 'ask', place: 'app', title: 'The app sends a request',
      text: `It asks for the model ${row.model} and does not choose a provider.`,
      wire: lines('POST /v1/chat/completions', `model: ${row.model}`, row.stream && 'stream: true'),
    },
    {
      id: 'key', place: 'gateway', title: `The key belongs to ${row.team}`,
      text: 'The gateway knows the team by its key, and which models the team may use.',
      wire: `team: ${row.team}\nmodel: ${row.model}, allowed`,
    },
  ]
  if (isRefused(row)) {
    const { title, detail } = describeErrorCode(row.error_code ?? 'refused')
    steps.push({ id: 'refuse', place: 'store', title, text: detail, wire: `${row.error_code}\n\nno provider is called`, tone: 'stop' })
  } else {
    steps.push({
      id: 'hold', place: 'store', title: 'Redis holds the budget',
      text: 'The most this call could cost is set aside first, so that calls at the same time cannot overspend together.',
      wire: `reserve\nteam: ${row.team}\nbudget, requests and tokens: enough`,
    })
    row.attempts.forEach((attempt, index) => steps.push(attemptStep(row, attempt, index)))
    steps.push({
      id: 'settle', place: 'store', title: row.cost_usd > 0 ? `Redis settles ${formatUsd(row.cost_usd)}` : 'Redis returns the hold',
      text: row.cost_usd > 0
        ? `${row.usage_estimated ? 'The provider reported no usage, so the cost is an estimate.' : 'The real cost is charged.'} The rest of the hold goes back to the team.`
        : 'Nobody answered, so nothing is charged.',
      wire: `settle\nteam: ${row.team}\ntokens: ${formatCount(row.input_tokens)} in, ${formatCount(row.output_tokens)} out\ncharge: ${formatUsd(row.cost_usd)}`,
    })
  }
  steps.push(replyStep(row))
  return steps
}

function replyStep(row: RequestRow): Step {
  const base = { id: 'reply', place: 'app' as const }
  // A stream that breaks has sent its headers, with the 200, long before.
  const started = row.provider !== null
  const headers = lines(
    started ? 'HTTP/1.1 200' : `HTTP/1.1 ${row.status}`,
    started && `x-gateway-provider: ${row.provider}`,
    started && `x-gateway-model: ${row.upstream_model}`,
    started && row.error_code === null && failedOf(row.attempts).length > 0 && `x-gateway-failed-providers: ${failedOf(row.attempts).join(',')}`,
    row.error_code === 'budget_exceeded' && 'x-should-retry: false',
    `x-request-id: ${row.id}`,
    row.error_code && `\nerror: ${row.error_code}`,
  )
  if (row.status === 499) return { ...base, title: 'The app has left', text: 'It closed the connection before the answer was complete.', wire: `connection closed\n\nx-request-id: ${row.id}` }
  if (isRefused(row)) return { ...base, tone: 'stop', title: 'The app gets a clear no', text: `Status ${row.status} after ${formatMs(row.latency_ms)}. No provider was called and nothing was charged.`, wire: headers }
  if (row.error_code === 'stream_interrupted') return { ...base, tone: 'stop', title: 'The answer breaks off', text: 'The app gets an error at the end of the stream, so it knows that the answer is not complete.', wire: headers }
  if (row.status >= 400) return { ...base, tone: 'stop', title: 'The app gets an error', text: `Status ${row.status} after ${formatMs(row.latency_ms)}.`, wire: headers }
  return {
    ...base, tone: 'clear', title: 'The app gets its answer', wire: headers,
    text: hasFailedOver(row) ? 'One normal reply. The headers say who gave it and who did not.' : 'One normal reply. The headers say who gave it.',
  }
}

/** The page's headline: how things stand for this request at step `index`. */
export function headline(row: RequestRow, steps: readonly Step[], index: number): string {
  const step = steps[index]
  if (!step) return 'Live'
  const outcome = steps.findLastIndex((candidate) => candidate.place.startsWith('provider:') || candidate.id === 'refuse')
  if (index < (outcome < 0 ? steps.length - 1 : outcome)) {
    if (step.place.startsWith('provider:')) return `${step.title}.`
    return index < 2 ? `${row.team} asks for ${row.model}.` : 'Looking for a provider.'
  }
  if (row.status === 499) return 'The app left early.'
  if (row.error_code === 'budget_exceeded') return 'Stopped at the budget.'
  if (row.error_code === 'rate_limit_exceeded') return 'Stopped at the rate limit.'
  if (isRefused(row)) return 'Stopped at the gateway.'
  if (row.error_code === 'stream_interrupted') return `${row.provider} broke off.`
  if (row.status >= 400) return 'No provider could answer.'
  return hasFailedOver(row) ? `Rerouted to ${row.provider}.` : `Straight through to ${row.provider}.`
}
