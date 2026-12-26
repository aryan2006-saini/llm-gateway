import { Signal } from '@/components/ui/signal'
import { useGatewayState } from '@/lib/queries'
import type { SignalText } from '@/lib/signals'

function useConnection(): SignalText {
  const { data, isError } = useGatewayState()
  if (isError) return { state: 'stop', label: data ? 'Connection lost' : 'No connection' }
  if (!data) return { state: 'off', label: 'Connecting' }
  if (!data.limiter_available) return { state: 'caution', label: 'Redis unavailable' }
  return { state: 'clear', label: 'Connected' }
}

/** Whether what the console shows is current. Announced when it changes. */
export function Connection() {
  const { state, label } = useConnection()
  return (
    <div role="status" className="text-sm whitespace-nowrap">
      <Signal state={state}>{label}</Signal>
    </div>
  )
}
