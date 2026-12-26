import { ApiError, NetworkError, toApiError } from '@/lib/api'
import { readSse } from './sse'

export interface ChatBody {
  model: string
  messages: { role: 'system' | 'user'; content: string }[]
  max_tokens?: number
  stream?: true
  stream_options?: { include_usage: true }
}

export interface Usage {
  input: number
  output: number
}

/** Who answered, from the response headers. */
export interface Route {
  requestId: string | null
  provider: string | null
  model: string | null
  failed: string[]
}

export type ChatEvent =
  | { type: 'route'; route: Route }
  | { type: 'text'; text: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'finish'; reason: string }

/** A refusal with the wait the gateway asks for. */
export class RetryLater extends ApiError {
  readonly seconds: number

  constructor({ status, code, message }: ApiError, seconds: number) {
    super(status, code, message)
    this.seconds = seconds
  }
}

interface Payload {
  choices?: { delta?: { content?: string | null }; message?: { content?: string | null }; finish_reason?: string | null }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null
  error?: { code?: string; message?: string }
}

export interface Prompt {
  model: string
  system: string
  user: string
  maxTokens: number | null
  stream: boolean
}

export function buildBody({ model, system, user, maxTokens, stream }: Prompt): ChatBody {
  return {
    model,
    messages: [
      ...(system.trim() ? [{ role: 'system' as const, content: system }] : []),
      { role: 'user', content: user },
    ],
    ...(maxTokens !== null && { max_tokens: maxTokens }),
    ...(stream && { stream: true, stream_options: { include_usage: true } }),
  }
}

/** The same request for a terminal. The key stays out of it. */
export function toCurl(body: ChatBody, origin: string): string {
  const fields = Object.entries(body).map(([name, value]) => `    ${JSON.stringify(name)}: ${JSON.stringify(value)}`)
  const json = `{\n${fields.join(',\n')}\n  }`.replaceAll("'", `'\\''`)
  return [
    `curl${body.stream ? ' -N' : ''} ${origin}/v1/chat/completions \\`,
    `  -H "Authorization: Bearer $TEAM_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${json}'`,
  ].join('\n')
}

const auth = (key: string) => ({ Authorization: `Bearer ${key}` })

/** Outside TanStack Query: a refused team key must not end the admin session. */
export async function listModels(key: string, signal: AbortSignal): Promise<string[]> {
  const response = await send('/v1/models', { headers: auth(key), signal })
  const { data } = (await response.json()) as { data: { id: string }[] }
  return data.map((model) => model.id)
}

async function send(path: string, init: RequestInit & { signal: AbortSignal }): Promise<Response> {
  let response: Response
  try {
    response = await fetch(path, init)
  } catch (error) {
    if (init.signal.aborted) throw error
    throw new NetworkError(error)
  }
  if (response.ok) return response
  const error = await toApiError(response)
  const seconds = Number(response.headers.get('retry-after'))
  throw seconds > 0 ? new RetryLater(error, seconds) : error
}

const interrupted = (message: string) => new ApiError(502, 'stream_interrupted', message)

function readPayload(payload: Payload, onEvent: (event: ChatEvent) => void) {
  if (payload.error) {
    throw new ApiError(502, payload.error.code ?? 'stream_interrupted', payload.error.message ?? 'The stream broke off.')
  }
  const choice = payload.choices?.[0]
  const text = choice?.delta?.content ?? choice?.message?.content
  if (text) onEvent({ type: 'text', text })
  if (choice?.finish_reason) onEvent({ type: 'finish', reason: choice.finish_reason })
  if (payload.usage) {
    const { prompt_tokens = 0, completion_tokens = 0 } = payload.usage
    onEvent({ type: 'usage', usage: { input: prompt_tokens, output: completion_tokens } })
  }
}

/** Sends a chat request and reports its answer piece by piece. Rejects when it fails or is aborted. */
export async function chat(key: string, body: ChatBody, signal: AbortSignal, onEvent: (event: ChatEvent) => void) {
  const response = await send('/v1/chat/completions', {
    method: 'POST',
    headers: { ...auth(key), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const { headers } = response
  onEvent({
    type: 'route',
    route: {
      requestId: headers.get('x-request-id'),
      provider: headers.get('x-gateway-provider'),
      model: headers.get('x-gateway-model'),
      failed: headers.get('x-gateway-failed-providers')?.split(',').filter(Boolean) ?? [],
    },
  })
  try {
    if (!body.stream || !response.body) return readPayload((await response.json()) as Payload, onEvent)
    let complete = false
    await readSse(response.body, (data) => {
      if (data === '[DONE]') complete = true
      else readPayload(JSON.parse(data) as Payload, onEvent)
    })
    if (!complete) throw interrupted('The connection closed before the answer was complete.')
  } catch (error) {
    if (error instanceof ApiError || signal.aborted) throw error
    throw interrupted('The connection broke before the answer was complete.')
  }
}
