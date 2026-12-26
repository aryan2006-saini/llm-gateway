import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { mockGateway } from './mock/plugin.ts'

const GATEWAY = 'http://127.0.0.1:8000'
const proxy = { '/admin': GATEWAY, '/v1': GATEWAY, '/readyz': GATEWAY }

export default defineConfig(({ mode }) => {
  // `--mode mock` answers the API from fixtures instead of a running gateway.
  const mock = mode === 'mock'
  return {
    base: '/console/',
    plugins: [react(), tailwindcss(), mock && mockGateway()],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    // The gateway serves the console with `default-src 'self'`, which refuses data: URLs.
    build: { assetsInlineLimit: 0 },
    server: { port: 5174, strictPort: true, proxy: mock ? undefined : proxy },
    preview: {
      port: 5174,
      strictPort: true,
      proxy: mock ? undefined : proxy,
      headers: { 'Content-Security-Policy': "default-src 'self'" },
    },
    test: {
      environment: 'jsdom',
      setupFiles: './src/test/setup.ts',
      css: { include: /tokens/ }, // tokens.test.ts reads the real file.
      env: { BASE_URL: '/console/' }, // Vitest resets it to '/'.
      restoreMocks: true,
      unstubGlobals: true,
    },
  }
})
