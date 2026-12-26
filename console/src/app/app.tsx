import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider, useAuth } from '@/lib/auth'
import { Shell } from './shell'
import { SignIn } from './sign-in'

function Gate() {
  return useAuth().key === null ? <SignIn /> : <Shell />
}

export function App() {
  return (
    <AuthProvider>
      <TooltipProvider delayDuration={400}>
        <Gate />
      </TooltipProvider>
    </AuthProvider>
  )
}
