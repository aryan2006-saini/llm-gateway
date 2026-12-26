import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider } from '@/lib/auth'
import { cases, request } from '@/test/fixtures'
import { createMockGateway, errorResponse } from '@/test/mock-gateway'
import { signIn } from '@/test/render'
import PlaygroundPage from '.'
import { buildBody, toCurl } from './chat'

const KEY = 'demo-search'
const HEADERS = {
  'x-request-id': 'req_play',
  'x-gateway-provider': 'anthropic',
  'x-gateway-model': 'mock-swift',
  'x-gateway-failed-providers': 'openai',
}

let gateway: ReturnType<typeof createMockGateway>
let sent: { body: Record<string, unknown>; signal: AbortSignal; key: string | null }[]
let answer: (signal: AbortSignal) => Response

beforeEach(() => {
  gateway = signIn()
  sent = []
  const admin = globalThis.fetch
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const key = new Headers(init.headers).get('authorization')
    if (path === '/v1/models') {
      if (key !== `Bearer ${KEY}`) return errorResponse(401, 'invalid_api_key', 'Invalid API key.')
      return Response.json({ data: [{ id: 'fast' }, { id: 'smart' }] })
    }
    if (path !== '/v1/chat/completions') return admin(path, init)
    sent.push({ body: JSON.parse(init.body as string), signal: init.signal!, key })
    return answer(init.signal!)
  })
})

/** A streamed answer the test feeds by hand. It fails when the request is aborted, like the real one. */
function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) })
  answer = (signal) => {
    signal.addEventListener('abort', () => controller.error(signal.reason))
    return new Response(body, { headers: HEADERS })
  }
  const raw = (text: string) => act(async () => controller.enqueue(new TextEncoder().encode(text)))
  return {
    raw,
    event: (payload: object) => raw(`data: ${JSON.stringify(payload)}\n\n`),
    words: (content: string) => raw(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`),
    close: () => act(async () => controller.close()),
  }
}

async function compose() {
  const user = userEvent.setup()
  render(<PlaygroundPage />, { wrapper: AuthProvider })
  await user.type(screen.getByLabelText('Team key'), KEY)
  await user.type(screen.getByLabelText('Your message'), 'Hello')
  await screen.findByRole('option', { name: 'fast' })
  return user
}

it('streams an answer and shows who gave it, how long it took and what it cost', async () => {
  const upstream = stream()
  const user = await compose()
  await user.selectOptions(screen.getByLabelText('Model'), 'smart')
  await user.keyboard('{Control>}{Enter}{/Control}')
  expect(sent[0]).toMatchObject({
    key: `Bearer ${KEY}`,
    body: { model: 'smart', messages: [{ role: 'user', content: 'Hello' }], max_tokens: 512, stream: true },
  })

  await upstream.words('Good ')
  await upstream.words('day')
  expect(screen.getByRole('group', { name: 'Text of the answer' })).toHaveTextContent('Good day')
  expect(screen.getByRole('list', { name: 'Providers asked' })).toHaveTextContent('openaiDid not answeranthropicmock-swift')
  // Screen readers hear that it arrives, not each piece.
  expect(screen.getByText('The answer is arriving.')).toHaveAttribute('role', 'status')

  await upstream.event({ choices: [], usage: { prompt_tokens: 24, completion_tokens: 15 } })
  await upstream.raw('data: [DONE]\n\n')
  await upstream.close()
  expect(await screen.findByText('Answer complete, from anthropic.')).toBeInTheDocument()
  expect(screen.getByText('24 in, 15 out')).toBeInTheDocument()
  expect(screen.getByText('Waiting for the log')).toBeInTheDocument()

  gateway.requests.push(request(90, { ...cases.failedOver, id: 'req_play', cursor_id: '9999999999999-0', cost_usd: 0.0123 }))
  expect(await screen.findByText('$0.0123', {}, { timeout: 3000 })).toBeInTheDocument()
  expect(screen.getAllByText(/Failed after/)).toHaveLength(2)
})

it('stops on request and keeps what has arrived', async () => {
  const upstream = stream()
  const user = await compose()
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await upstream.words('Half an')
  // The form's button. The answer has its own for screens where the form is out of sight.
  expect(screen.getByRole('button', { name: 'Stop the answer' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Stop' }))
  expect(sent[0]!.signal.aborted).toBe(true)
  expect(await screen.findByText('Stopped by you')).toBeInTheDocument()
  expect(screen.getByText('Half an')).toBeInTheDocument()
  expect(screen.queryByRole('group', { name: 'Text of the answer', busy: true })).not.toBeInTheDocument()
})

describe('failures', () => {
  it('keeps the partial answer when the gateway reports a broken stream', async () => {
    const upstream = stream()
    const user = await compose()
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await upstream.words('Half an')
    await upstream.event({ error: { code: 'stream_interrupted', message: 'The provider stream was interrupted.' } })
    expect(await screen.findByText('Stream broke off')).toBeInTheDocument()
    expect(screen.getByText('Half an')).toBeInTheDocument()
  })

  it('does not take a closed connection for a finished answer', async () => {
    const upstream = stream()
    const user = await compose()
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await upstream.words('Half an')
    await upstream.close()
    expect(await screen.findByText('The connection closed before the answer was complete.')).toBeInTheDocument()
  })

  it('says how long to wait at a rate limit', async () => {
    answer = () =>
      Response.json(
        { error: { code: 'rate_limit_exceeded', message: "team 'search' is over its limit" } },
        { status: 429, headers: { 'retry-after': '7' } },
      )
    const user = await compose()
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText("Team 'search' is over its limit. Try again in 7 s.")).toBeInTheDocument()
    expect(screen.getByText('Refused')).toBeInTheDocument()
  })

  it('does not suggest waiting when the budget is gone', async () => {
    answer = () => errorResponse(429, 'budget_exceeded', 'team has reached its monthly budget')
    const user = await compose()
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Budget used up')).toBeInTheDocument()
    expect(screen.getByText(/until next month/)).toBeInTheDocument()
  })

  it('explains a wrong team key without ending the admin session', async () => {
    const user = userEvent.setup()
    render(<PlaygroundPage />, { wrapper: AuthProvider })
    await user.type(screen.getByLabelText('Team key'), 'wrong{Enter}')
    expect(await screen.findByText(/does not know this team key/)).toBeInTheDocument()
    expect(sessionStorage).toHaveLength(1)
  })
})

it('shows the routes requests would take now, and only the chosen model once a key is known', async () => {
  render(<PlaygroundPage />, { wrapper: AuthProvider })
  const route = await screen.findByRole('list', { name: 'Providers for fast' })
  expect(route).toHaveTextContent('openaiSkipped: circuit open, no API keyanthropicTried first nowollamaIf anthropic fails, by one request at a time')
  expect(screen.getByRole('list', { name: 'Providers for smart' })).toBeInTheDocument()
  await userEvent.type(screen.getByLabelText('Team key'), `${KEY}{Enter}`)
  await waitFor(() => expect(screen.queryByRole('list', { name: 'Providers for smart' })).not.toBeInTheDocument())
  expect(screen.getByRole('list', { name: 'Providers for fast' })).toBeInTheDocument()
})

it('sends once the models are known when Send comes first', async () => {
  answer = () => Response.json({ choices: [{ message: { content: 'Hi' } }] }, { headers: HEADERS })
  const user = userEvent.setup()
  render(<PlaygroundPage />, { wrapper: AuthProvider })
  await user.type(screen.getByLabelText('Your message'), 'Hello')
  await user.type(screen.getByLabelText('Team key'), KEY)
  await user.keyboard('{Control>}{Enter}{/Control}')
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]!.body).toMatchObject({ model: 'fast' })
})

it('opens the options when one of them is wrong', async () => {
  const user = await compose()
  const field = screen.getByLabelText('Max tokens')
  const options = field.closest('details')!
  await user.click(within(options).getByText('Options'))
  await user.clear(field)
  await user.type(field, '1.5')
  await user.click(within(options).getByText('Options'))
  expect(options.open).toBe(false)
  await user.click(screen.getByRole('button', { name: 'Send' }))
  expect(options.open).toBe(true)
  expect(field).toHaveFocus()
  expect(sent).toHaveLength(0)
})

it('names what is missing and goes there', async () => {
  const user = userEvent.setup()
  render(<PlaygroundPage />, { wrapper: AuthProvider })
  await user.click(screen.getByRole('button', { name: 'Send' }))
  expect(screen.getByText('Enter a team key.')).toBeInTheDocument()
  expect(screen.getByText('Write a message to send.')).toBeInTheDocument()
  expect(screen.getByLabelText('Team key')).toHaveFocus()
  expect(sent).toHaveLength(0)
})

it('never shows or stores the team key', async () => {
  await compose()
  await waitFor(() => expect(screen.getByLabelText('curl command')).toHaveTextContent('Bearer $TEAM_KEY'))
  expect(document.body.textContent).not.toContain(KEY)
  expect(JSON.stringify([{ ...sessionStorage }, { ...localStorage }])).not.toContain(KEY)
})

it('quotes the message for the shell', () => {
  const body = buildBody({ model: 'fast', system: ' ', user: `it's "$HOME"`, maxTokens: null, stream: false })
  expect(body).toEqual({ model: 'fast', messages: [{ role: 'user', content: `it's "$HOME"` }] })
  expect(toCurl(body, 'http://gw')).toContain(String.raw`it'\''s \"$HOME\"`)
})
