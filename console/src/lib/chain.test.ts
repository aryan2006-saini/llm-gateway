import { describe, expect, it } from 'vitest'
import { state } from '@/test/fixtures'
import { planChain, summarize } from './chain'
import type { Circuit, Provider } from './types'

const fast = state.models[0]! // openai, anthropic, ollama

const providers = (states: Record<string, Circuit | 'no key'>): Provider[] =>
  Object.entries(states).map(([name, value]) => ({
    name, type: name, ready: value !== 'no key', circuit: value === 'no key' ? 'closed' : value,
  }))

const roles = (states: Record<string, Circuit | 'no key'>) => {
  const { next, stops } = planChain(fast, providers(states))
  return { next, roles: stops.map((stop) => stop.role) }
}

describe('the target that would be tried first', () => {
  it('is the first one with a closed circuit and a key', () => {
    expect(roles({ openai: 'closed', anthropic: 'closed', ollama: 'closed' })).toEqual({ next: 0, roles: ['next', 'fallback', 'fallback'] })
    expect(roles({ openai: 'open', anthropic: 'no key', ollama: 'closed' })).toEqual({ next: 2, roles: ['skipped', 'skipped', 'next'] })
  })

  it('is a trial when the circuit is half open', () => {
    expect(roles({ openai: 'half_open', anthropic: 'closed', ollama: 'closed' })).toEqual({ next: 0, roles: ['trial', 'fallback', 'fallback'] })
  })

  it('does not exist when every target is skipped', () => {
    expect(roles({ openai: 'open', anthropic: 'open', ollama: 'no key' })).toEqual({ next: null, roles: ['skipped', 'skipped', 'skipped'] })
  })

  it('comes with the reasons for skipping others, and with what a failure leads to', () => {
    const { stops } = planChain(fast, state.providers)
    expect(stops.map(({ note }) => note)).toEqual([
      'Skipped: circuit open, no API key',
      'Tried first now',
      'If anthropic fails, by one request at a time',
    ])
  })

  it('fits in one sentence', () => {
    const sentence = (states: Parameters<typeof providers>[0]) => summarize(planChain(fast, providers(states)))
    expect(sentence({ openai: 'closed', anthropic: 'closed', ollama: 'closed' })).toEqual({ state: 'clear', label: 'openai now, then anthropic, then ollama' })
    expect(sentence({ openai: 'open', anthropic: 'closed', ollama: 'no key' })).toEqual({ state: 'caution', label: 'anthropic now, nobody after it' })
    expect(sentence({ openai: 'open', anthropic: 'open', ollama: 'open' }).state).toBe('stop')
  })
})
