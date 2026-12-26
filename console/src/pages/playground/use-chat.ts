import { useCallback, useEffect, useRef, useState } from 'react'
import { type ChatBody, type Route, type Usage, chat } from './chat'

export interface Run {
  status: 'waiting' | 'answering' | 'done' | 'stopped' | 'failed'
  /** The model alias that was asked for. */
  model: string
  streamed: boolean
  text: string
  route: Route | null
  usage: Usage | null
  finishReason: string | null
  /** Both measured in this browser, so they include the network. */
  firstTokenMs: number | null
  totalMs: number | null
  error: unknown
}

export const isRunning = (run: Run | null) => run?.status === 'waiting' || run?.status === 'answering'

/** One request at a time. A new one replaces the last, and leaving the page stops it. */
export function useChat() {
  const [run, setRun] = useState<Run | null>(null)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => () => controller.current?.abort(), [])

  const send = useCallback(async (key: string, body: ChatBody) => {
    controller.current?.abort()
    const mine = new AbortController()
    controller.current = mine
    const update = (change: (run: Run) => Partial<Run>) => {
      if (controller.current === mine) setRun((run) => run && { ...run, ...change(run) })
    }
    const started = performance.now()
    const elapsed = () => performance.now() - started

    setRun({
      status: 'waiting', model: body.model, streamed: body.stream === true, text: '', route: null, usage: null,
      finishReason: null, firstTokenMs: null, totalMs: null, error: null,
    })
    try {
      await chat(key, body, mine.signal, (event) => {
        const at = elapsed()
        if (event.type === 'route') update(() => ({ route: event.route }))
        else if (event.type === 'usage') update(() => ({ usage: event.usage }))
        else if (event.type === 'finish') update(() => ({ finishReason: event.reason }))
        else update((run) => ({ status: 'answering', text: run.text + event.text, firstTokenMs: run.firstTokenMs ?? at }))
      })
      const totalMs = elapsed()
      update(() => ({ status: 'done', totalMs }))
    } catch (error) {
      const totalMs = elapsed()
      update(() => (mine.signal.aborted ? { status: 'stopped', totalMs } : { status: 'failed', totalMs, error }))
    }
  }, [])

  const stop = useCallback(() => controller.current?.abort(), [])
  return { run, send, stop }
}
