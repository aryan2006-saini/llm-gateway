import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, NetworkError, toApiError } from '@/lib/api'
import { useAdminKey } from '@/lib/auth'
import type { Estimate, Lab, RunDetail, RunSummary, Selection } from './types'

const LAB_KEY = ['evals'] as const
const runKey = (id: string) => ['evals-run', id] as const
const TIMEOUT_MS = 10_000
const POLL_MS = 1500

async function call<T>(path: string, key: string, init: { body?: unknown; post?: boolean; signal?: AbortSignal } = {}) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  try {
    const response = await fetch(`/admin/evals${path}`, {
      method: init.post ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${key}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    })
    if (!response.ok) throw await toApiError(response)
    return (await response.json()) as T
  } catch (error) {
    if (error instanceof ApiError || init.signal?.aborted) throw error
    throw new NetworkError(error)
  }
}

/** Null instead of a 404. The lab is off or the run is gone; elsewhere a 404 ends the session. */
async function orNull<T>(answer: Promise<T>): Promise<T | null> {
  try {
    return await answer
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

/** Suites, candidates and runs. Null when the lab is off. Polled only while a run is in progress. */
export function useLab() {
  const key = useAdminKey()
  return useQuery({
    queryKey: LAB_KEY,
    queryFn: ({ signal }) => orNull(call<Lab>('', key, { signal })),
    refetchInterval: ({ state }) => (state.data?.running_run_id ? POLL_MS : false),
  })
}

/** One run with its cases and answers. Large, so it is loaded only where they are shown. */
export function useRunDetail(id: string | undefined, enabled: boolean) {
  const key = useAdminKey()
  return useQuery({
    queryKey: runKey(id ?? ''),
    queryFn: ({ signal }) => orNull(call<RunDetail>(`/runs/${encodeURIComponent(id!)}`, key, { signal })),
    enabled: enabled && id !== undefined,
    refetchInterval: ({ state }) => (state.data?.status === 'running' ? POLL_MS : false),
    staleTime: ({ state }) => (state.data && state.data.status !== 'running' ? Infinity : 0),
  })
}

/** What a selection would send and cost at most. Null when the lab was turned off meanwhile. */
export function useEstimate(selection: Selection, enabled: boolean) {
  const key = useAdminKey()
  return useQuery({
    queryKey: ['evals-estimate', selection],
    queryFn: ({ signal }) => orNull(call<Estimate>('/estimate', key, { post: true, body: selection, signal })),
    enabled,
    placeholderData: keepPreviousData,
  })
}

export function useStartRun() {
  const key = useAdminKey()
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: Selection & { budget_usd: number }) => call<RunSummary>('/runs', key, { post: true, body }),
    onSuccess: (run) => {
      client.setQueryData<Lab | null>(LAB_KEY, (lab) =>
        lab && { ...lab, running_run_id: run.id, runs: [run, ...lab.runs.filter(({ id }) => id !== run.id)] },
      )
    },
    // After a refusal too: somebody else's run may be the reason.
    onSettled: () => client.invalidateQueries({ queryKey: LAB_KEY }),
  })
}

export function useCancelRun() {
  const key = useAdminKey()
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => call<RunSummary>(`/runs/${encodeURIComponent(id)}/cancel`, key, { post: true }),
    onSettled: (_run, _error, id) =>
      Promise.all([
        client.invalidateQueries({ queryKey: LAB_KEY }),
        client.invalidateQueries({ queryKey: runKey(id) }),
      ]),
  })
}
