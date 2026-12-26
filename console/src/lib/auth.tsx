import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { type ReactNode, createContext, use, useCallback, useMemo, useState } from 'react'
import { ApiError, getState } from './api'
import { STATE_KEY } from './query-keys'

const STORAGE_KEY = 'gateway-console.admin-key'

interface Auth {
  key: string | null
  /** Checks the key with the gateway and rejects if it is refused. */
  signIn: (key: string) => Promise<void>
  signOut: () => void
  /** Why the gateway ended the session, if it did. */
  endedBy: ApiError | null
}

const AuthContext = createContext<Auth | null>(null)

export function useAuth(): Auth {
  const auth = use(AuthContext)
  if (!auth) throw new Error('useAuth needs an AuthProvider')
  return auth
}

/** The admin key. Only for signed-in parts of the console. */
export function useAdminKey(): string {
  const { key } = useAuth()
  if (key === null) throw new Error('useAdminKey needs a signed-in user')
  return key
}

/** Holds the admin key for this browser tab, and the cache of everything read with it. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [key, setKey] = useState(() => sessionStorage.getItem(STORAGE_KEY))
  const [endedBy, setEndedBy] = useState<ApiError | null>(null)

  const [client] = useState(() => {
    const onError = (error: Error) => {
      // The key was rotated or removed while the console was open.
      if (error instanceof ApiError && (error.status === 401 || error.status === 404)) {
        sessionStorage.removeItem(STORAGE_KEY)
        setKey(null)
        setEndedBy(error)
        client.clear()
      }
    }
    const client = new QueryClient({
      queryCache: new QueryCache({ onError }),
      defaultOptions: { queries: { retry: false } }, // Polling already tries again.
    })
    return client
  })

  const signIn = useCallback(
    async (candidate: string) => {
      const state = await getState(candidate)
      client.setQueryData(STATE_KEY, state)
      sessionStorage.setItem(STORAGE_KEY, candidate)
      setEndedBy(null)
      setKey(candidate)
    },
    [client],
  )

  const signOut = useCallback(() => {
    sessionStorage.removeItem(STORAGE_KEY)
    setEndedBy(null)
    setKey(null)
    client.clear()
  }, [client])

  const auth = useMemo(() => ({ key, signIn, signOut, endedBy }), [key, signIn, signOut, endedBy])
  return (
    <AuthContext value={auth}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </AuthContext>
  )
}
