import type { IncomingMessage, ServerResponse } from 'node:http'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import { errorResponse } from '../src/test/mock-gateway.ts'
import type { RequestRow } from '../src/lib/types.ts'
import { cases, state } from '../src/test/fixtures.ts'

const ANSWER = 'The first provider was down, so this answer came from the second one.'
const usage = { prompt_tokens: 24, completion_tokens: 15, total_tokens: 39 }

/**
 * GET /v1/models and POST /v1/chat/completions with `demo-<team>` as key, after a pretend failover.
 * `demo-support` is over budget, `demo-research` over its rate limit, and a message with the word
 * "break" ends in a broken stream. Finished requests go to `log`.
 */
export async function chat(req: IncomingMessage, res: ServerResponse, log: RequestRow[]) {
  const fail = async (status: number, code: string, message: string, headers = {}) => {
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' })
    res.end(await errorResponse(status, code, message).text())
  }
  const team = state.teams.find(({ name }) => req.headers.authorization === `Bearer demo-${name}`)
  if (!team) return fail(401, 'invalid_api_key', 'Invalid API key.')
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: team.models.map((id) => ({ id, object: 'model' })) }))
    return
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return fail(404, 'not_found', 'Not found.')

  const sent = await text(req)
  const body = JSON.parse(sent) as { model: string; stream?: boolean }
  const targets = state.models.find((model) => model.alias === body.model)?.targets
  if (!targets) return fail(404, 'model_not_found', `Model '${body.model}' is not available to this team.`)

  if (team.name === 'support') {
    return fail(429, 'budget_exceeded', "team 'support' has reached its monthly budget of $0.05")
  }
  if (team.name === 'research') {
    const message = "team 'research' is over its limit of 10 requests per minute"
    return fail(429, 'rate_limit_exceeded', message, { 'retry-after': '6' })
  }

  const target = targets.find((candidate) => candidate.provider === 'anthropic') ?? targets[0]!
  const id = `req_${crypto.randomUUID().replaceAll('-', '')}`
  const at = Date.now()
  const record = (override: Partial<RequestRow> = {}) =>
    log.push({
      ...cases.failedOver, id, at, cursor_id: `${Date.now()}-play`, team: team.name, model: body.model,
      stream: body.stream === true, provider: target.provider, upstream_model: target.model,
      input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens,
      cost_usd: (usage.prompt_tokens * target.input_usd_per_mtok + usage.completion_tokens * target.output_usd_per_mtok) / 1e6,
      latency_ms: Date.now() - at, ...override,
    })
  const headers = {
    'x-request-id': id,
    'x-gateway-provider': target.provider,
    'x-gateway-model': target.model,
    'x-gateway-failed-providers': 'openai',
  }
  const base = { id: 'chatcmpl-mock', created: Math.floor(Date.now() / 1000), model: body.model }
  await sleep(400)

  if (!body.stream) {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' })
    const message = { role: 'assistant', content: ANSWER }
    const choices = [{ index: 0, message, finish_reason: 'stop' }]
    res.end(JSON.stringify({ ...base, object: 'chat.completion', choices, usage }))
    record()
    return
  }
  res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream' })
  const event = (chunk: object) =>
    res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', ...chunk })}\n\n`)
  const words = ANSWER.split(/(?<= )/)
  for (const word of sent.includes('break') ? words.slice(0, 6) : words) {
    if (res.destroyed) return void record({ status: 499, usage_estimated: true })
    event({ choices: [{ index: 0, delta: { content: word }, finish_reason: null }] })
    await sleep(60)
  }
  if (sent.includes('break')) {
    const broken = errorResponse(502, 'stream_interrupted', 'The provider stream was interrupted.')
    res.end(`data: ${await broken.text()}\n\n`)
    record({ status: 502, error_code: 'stream_interrupted', usage_estimated: true })
    return
  }
  event({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  event({ choices: [], usage })
  res.end('data: [DONE]\n\n')
  record()
}
