import { CIRCUIT_SIGNAL, type SignalText } from './signals'
import type { Model, Provider, Target } from './types'

/** What happens to a target when the next request arrives. */
export type Role = 'next' | 'trial' | 'skipped' | 'fallback'

export interface Stop {
  target: Target
  role: Role
  signal: SignalText
  /** Why it is skipped, or what is special about it. */
  note: string
}

export interface Chain {
  alias: string
  stops: Stop[]
  /** Position of the target that would be tried first right now, or null if all would be skipped. */
  next: number | null
}

/** The provider's lamp. Without a key it is out of service, whatever its circuit says. */
export function providerSignal({ circuit, ready }: Provider): SignalText {
  const { state, label } = CIRCUIT_SIGNAL[circuit]
  if (ready) return { state, label: `Circuit ${label.toLowerCase()}` }
  return circuit === 'open'
    ? { state, label: 'Circuit open, no API key' }
    : { state: 'off', label: 'No API key' }
}

/**
 * Walks a failover chain the way the router does. An open circuit is skipped, and so in effect is a
 * provider without a key: its attempt fails inside the gateway. A half-open circuit takes one trial
 * request at a time; the others go on to the next target.
 */
export function planChain(model: Model, providers: readonly Provider[]): Chain {
  let next: number | null = null
  /** The target before this one that would be tried. */
  let before = ''
  const stops = model.targets.map((target, index): Stop => {
    const provider = providers.find((candidate) => candidate.name === target.provider)
    if (!provider) return { target, role: 'skipped', signal: { state: 'off', label: 'Unknown' }, note: 'Skipped: unknown provider' }
    const signal = providerSignal(provider)
    const open = provider.circuit === 'open'
    if (open || !provider.ready) {
      const reasons = [open && 'circuit open', !provider.ready && 'no API key'].filter(Boolean)
      return { target, role: 'skipped', signal, note: `Skipped: ${reasons.join(', ')}` }
    }
    const first = next === null
    next ??= index
    const trial = provider.circuit === 'half_open'
    const when = first ? 'Tried first now' : `If ${before} fails`
    before = provider.name
    return {
      target,
      role: !first ? 'fallback' : trial ? 'trial' : 'next',
      signal,
      note: trial ? `${when}, by one request at a time` : when,
    }
  })
  return { alias: model.alias, stops, next }
}

/** The chain in one sentence: who is asked now, and who after that. */
export function summarize({ stops, next }: Chain): SignalText {
  if (next === null) return { state: 'stop', label: 'No provider can answer right now' }
  const [first, ...rest] = stops.filter(({ role }) => role !== 'skipped').map(({ target }) => target.provider)
  const label = rest.length > 0 ? `${first} now, then ${rest.join(', then ')}` : `${first} now, nobody after it`
  const impaired = stops[next]!.role === 'trial' || stops.some(({ role }) => role === 'skipped')
  return { state: impaired ? 'caution' : 'clear', label }
}
