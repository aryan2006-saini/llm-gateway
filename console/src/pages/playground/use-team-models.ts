import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { listModels } from './chat'

type Status = 'empty' | 'loading' | 'loaded' | 'failed'

interface TeamModels {
  status: Status
  models: string[]
  /** Why the models could not be read. */
  problem?: string
}

const NOTHING: TeamModels = { status: 'empty', models: [] }

function explain(error: unknown): string {
  if (error instanceof ApiError && error.status === 401) {
    return 'The gateway does not know this team key. The admin key does not work here.'
  }
  const { title, detail } = describeError(error)
  return `${title}. ${detail}`
}

/** The models a team key may use. Loaded once the key is complete, not on every keystroke. */
export function useTeamModels() {
  const [result, setResult] = useState(NOTHING)
  const pending = useRef<{ key: string; controller: AbortController; models: Promise<string[] | null> } | null>(null)

  const forget = useCallback(() => {
    pending.current?.controller.abort()
    pending.current = null
    setResult(NOTHING)
  }, [])

  /** Resolves to null when the key was refused or changed in the meantime. */
  const load = useCallback(async (typed: string): Promise<string[] | null> => {
    const key = typed.trim()
    if (!key) return null
    if (pending.current?.key === key) return pending.current.models
    pending.current?.controller.abort()
    const controller = new AbortController()
    const current = () => pending.current?.controller === controller
    const read = async () => {
      try {
        const models = await listModels(key, controller.signal)
        if (!current()) return null
        setResult({ status: 'loaded', models })
        return models
      } catch (error) {
        if (!current()) return null
        pending.current = null // So that the same key can be tried again.
        setResult({ status: 'failed', models: [], problem: explain(error) })
        return null
      }
    }
    setResult({ status: 'loading', models: [] })
    const models = read()
    pending.current = { key, controller, models }
    return models
  }, [])

  useEffect(() => () => pending.current?.controller.abort(), [])
  return { ...result, load, forget }
}
