import { describe, expect, it } from 'vitest'
import { createSseParser, readSse } from './sse'

const parse = (chunks: string[]) => {
  const events: string[] = []
  const push = createSseParser((data) => events.push(data))
  chunks.forEach(push)
  return events
}

describe('SSE parser', () => {
  it('gives the same events wherever the text is cut', () => {
    const text = ': ping\r\n\r\ndata: {"a":1}\r\n\r\nevent: x\ndata: one\ndata:two\n\ndata: [DONE]\r\r'
    const whole = ['{"a":1}', 'one\ntwo', '[DONE]']
    for (let cut = 0; cut <= text.length; cut++) {
      expect(parse([text.slice(0, cut), text.slice(cut), '\n'])).toEqual(whole)
    }
    expect(parse([...text, '\n'])).toEqual(whole)
  })

  it('drops an event that never ended', () => {
    expect(parse(['data: one\n\ndata: tw'])).toEqual(['one'])
  })

  it('joins characters cut in half', async () => {
    const bytes = new TextEncoder().encode('data: नमस्ते 🚆\n\n')
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]))
        controller.close()
      },
    })
    const events: string[] = []
    await readSse(body, (data) => events.push(data))
    expect(events).toEqual(['नमस्ते 🚆'])
  })
})
