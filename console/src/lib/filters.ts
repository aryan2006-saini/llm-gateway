import { useCallback, useMemo } from 'react'
import type { Focus } from './journeys'
import { useSearchParam } from './router'

/** The filters in the address, the same ones on Traffic and on Requests: ?team=search&model=fast&provider=openai&result=refused */
export function useFilters() {
  const [team, setTeam] = useSearchParam('team')
  const [model, setModel] = useSearchParam('model')
  const [provider, setProvider] = useSearchParam('provider')
  const [result, setResult] = useSearchParam('result')
  const clear = useCallback(() => {
    setTeam(null)
    setModel(null)
    setProvider(null)
    setResult(null)
  }, [setTeam, setModel, setProvider, setResult])
  return useMemo(
    () => ({ team, model, provider, result, setTeam, setModel, setProvider, setResult, clear }),
    [team, model, provider, result, setTeam, setModel, setProvider, setResult, clear],
  )
}
export type Filters = ReturnType<typeof useFilters>

/** Selects one of a kind, or takes the selection back. */
export function useToggle({ team, model, provider, setTeam, setModel, setProvider }: Filters) {
  return useCallback(
    (kind: keyof Focus, name: string) => {
      if (kind === 'team') setTeam(team === name ? null : name)
      if (kind === 'model') setModel(model === name ? null : name)
      if (kind === 'provider') setProvider(provider === name ? null : name)
    },
    [team, model, provider, setTeam, setModel, setProvider],
  )
}
