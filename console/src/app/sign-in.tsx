import { type FormEvent, useState } from 'react'
import { Land } from '@/components/land'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/field'
import { useAuth } from '@/lib/auth'
import { type ErrorText, describeError } from '@/lib/errors'
import { Mark } from './mark'
import { ThemeSwitch } from './top-bar'

export function SignIn() {
  const { signIn, endedBy } = useAuth()
  const [key, setKey] = useState('')
  const [error, setError] = useState<ErrorText | null>(endedBy && describeError(endedBy))
  const [checking, setChecking] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const candidate = key.trim()
    if (!candidate) return setError({ title: 'Enter the admin key', detail: 'It is set in the gateway configuration.' })
    setChecking(true)
    try {
      await signIn(candidate)
    } catch (reason) {
      setError(describeError(reason))
      setChecking(false)
    }
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <Land route />
      <header className="page-x pt-[max(0.5rem,env(safe-area-inset-top))] lg:pt-4">
        <div className="glass flex min-h-12 items-center justify-between rounded-full pr-1.5 pl-4 font-bold">
          <span className="flex items-center gap-2.5">
            <Mark />
            LLM Gateway
          </span>
          <ThemeSwitch />
        </div>
      </header>
      <main className="page-x grid flex-1 content-center justify-items-center py-8 short:content-start short:py-4">
        <form noValidate onSubmit={(event) => void submit(event)} className="glass grid w-full max-w-md gap-4 rounded-overlay p-6 max-sm:p-5">
          <div>
            <h1 className="text-2xl font-bold">See where every request goes</h1>
            <p className="mt-1.5">Which provider answered, what it cost, and what happened when one of them failed.</p>
          </div>
          <Input
            label="Admin key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            value={key}
            onChange={(event) => setKey(event.target.value)}
            hint="Kept in this browser tab and forgotten when you close it."
            error={
              error && (
                <>
                  <span className="font-semibold">{error.title}.</span> {error.detail}
                </>
              )
            }
          />
          <Button type="submit" variant="primary" disabled={checking}>
            {checking ? 'Checking key' : 'Sign in'}
          </Button>
        </form>
      </main>
    </div>
  )
}
