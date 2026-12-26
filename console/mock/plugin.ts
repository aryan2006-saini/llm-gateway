import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Connect, Plugin } from 'vite'
import { NOW, cases } from '../src/test/fixtures.ts'
import { createMockGateway } from '../src/test/mock-gateway.ts'
import { chat } from './chat.ts'
import { mockEvals } from './evals.ts'

/** Answers /admin and /v1 from fixtures and keeps new requests coming. Never part of the bundle. */
export function mockGateway(): Plugin {
  const gateway = createMockGateway()
  const evals = mockEvals()
  const examples = Object.values(cases)
  let count = 0

  const shift = Date.now() - NOW
  for (const row of gateway.requests) row.at += shift

  const arrive = () => {
    // Mostly plain answers, with the other cases mixed in.
    const example = examples[count % 3 === 0 ? (count / 3) % examples.length : count % 2]!
    const at = Date.now()
    const pace = 0.7 + Math.random() * 0.8
    gateway.requests.push({
      ...example,
      at,
      cursor_id: `${at}-${count}`,
      id: `req_${count.toString(16).padStart(8, '0')}`,
      latency_ms: example.latency_ms * pace,
      first_token_ms: example.first_token_ms && example.first_token_ms * pace,
      attempts: example.attempts.map((attempt) => ({ ...attempt, ms: attempt.ms * pace })),
    })
    gateway.requests.splice(0, gateway.requests.length - 2000)
    gateway.state.generated_at = at
    count++
  }

  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    if (req.url?.startsWith('/v1/')) void chat(req, res, gateway.requests)
    else if (req.url?.startsWith('/admin/evals')) void evals(req, res)
    else if (req.url?.startsWith('/admin/')) void send(gateway.handle(toRequest(req)), res)
    else next()
  }
  const attach = (server: {
    middlewares: Connect.Server
    httpServer: { on(event: 'close', listener: () => void): unknown } | null
  }) => {
    const timer = setInterval(arrive, 700)
    server.httpServer?.on('close', () => clearInterval(timer))
    server.middlewares.use(middleware)
  }
  return { name: 'mock-gateway.ts', configureServer: attach, configurePreviewServer: attach }
}

const toRequest = (req: IncomingMessage) =>
  new Request(new URL(req.url ?? '/', 'http://mock'), {
    headers: { authorization: req.headers.authorization ?? '' },
  })

async function send(response: Response, res: ServerResponse) {
  res.writeHead(response.status, { 'Content-Type': 'application/json' })
  res.end(await response.text())
}
