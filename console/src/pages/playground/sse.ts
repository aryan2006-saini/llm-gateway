/**
 * Splits a server-sent event stream into the `data` of each event. Text may arrive cut at any
 * point. An event counts once its blank line has arrived; a rest without one is dropped, as the
 * standard says.
 */
export function createSseParser(onData: (data: string) => void) {
  let rest = ''
  let data: string[] = []

  const line = (text: string) => {
    if (text === '') {
      if (data.length > 0) onData(data.join('\n'))
      data = []
    } else if (text === 'data') data.push('')
    else if (text.startsWith('data:')) data.push(text.slice(text[5] === ' ' ? 6 : 5))
    // Comments and other fields are of no use here.
  }

  return (chunk: string) => {
    rest += chunk
    // A "\r" at the very end may be half of a "\r\n", so it waits for the next chunk.
    for (let match; (match = /\r\n|\n|\r(?!$)/.exec(rest)); ) {
      const text = rest.slice(0, match.index)
      rest = rest.slice(match.index + match[0].length)
      line(text)
    }
  }
}

/** Reads a response body as events. Characters cut in half between chunks are put back together. */
export async function readSse(body: ReadableStream<Uint8Array>, onData: (data: string) => void) {
  const push = createSseParser(onData)
  const reader = body.getReader()
  const decoder = new TextDecoder()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    push(decoder.decode(value, { stream: true }))
  }
}
