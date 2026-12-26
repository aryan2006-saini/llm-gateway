import { renderHook } from '@testing-library/react'
import { vi } from 'vitest'
import { AuthProvider } from '@/lib/auth'
import { ADMIN_KEY } from './fixtures'
import { createMockGateway } from './mock-gateway'

type MockGateway = ReturnType<typeof createMockGateway>

/** Sends every fetch to the mock gateway. */
export function mockFetch(gateway: MockGateway) {
  const fetch = vi.fn(async (path: string, init?: RequestInit) =>
    gateway.handle(new Request(new URL(path, 'http://gateway.test'), { headers: init?.headers })),
  )
  vi.stubGlobal('fetch', fetch)
  return fetch
}

/** Signs this test's browser tab in, against `gateway`. Render inside `AuthProvider` or `App` after it. */
export function signIn(gateway: MockGateway = createMockGateway()) {
  mockFetch(gateway)
  sessionStorage.setItem('gateway-console.admin-key', ADMIN_KEY)
  return gateway
}

export function renderSignedIn<T>(hook: () => T, gateway?: MockGateway) {
  signIn(gateway)
  return renderHook(hook, { wrapper: AuthProvider })
}
