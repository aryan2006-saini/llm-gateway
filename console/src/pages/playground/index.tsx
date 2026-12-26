import { type FormEvent, type KeyboardEvent, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Input, Select, Textarea } from '@/components/ui/field'
import { Notice } from '@/components/ui/notice'
import { PageHeader, Panel } from '@/components/ui/panel'
import { cn } from '@/lib/cn'
import { useGatewayState } from '@/lib/queries'
import { Answer } from './answer'
import { buildBody, toCurl } from './chat'
import { Disclosure } from './disclosure'
import { isRunning, useChat } from './use-chat'
import { useTeamModels } from './use-team-models'

const FILL = '[@media(min-width:48rem)_and_(min-height:40rem)]:min-h-[min(100dvh-12rem,46rem)]'

const isApple = /Mac|iPhone|iPad/.test(navigator.userAgent)

type Problems = Partial<Record<'key' | 'model' | 'user' | 'maxTokens', string>>

export default function PlaygroundPage() {
  const { data: state } = useGatewayState()
  const [key, setKey] = useState('')
  const [chosen, setChosen] = useState('')
  const [system, setSystem] = useState('')
  const [user, setUser] = useState('')
  const [maxTokens, setMaxTokens] = useState('512')
  const [stream, setStream] = useState(true)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [problems, setProblems] = useState<Problems>({})
  const team = useTeamModels()
  const { run, send, stop } = useChat()
  const form = useRef<HTMLFormElement>(null)
  const starting = useRef(false)
  const answer = useRef<HTMLDivElement>(null)

  const running = isRunning(run)
  const model = team.models.includes(chosen) ? chosen : (team.models[0] ?? '')
  const limit = maxTokens.trim() === '' ? null : Number(maxTokens)
  const body = buildBody({ model: model || 'MODEL', system, user, maxTokens: limit, stream })
  // Side by side both fill the window, unless the notice above takes room: Send has to stay in view.
  const height = state?.limiter_available === false ? undefined : FILL
  const curl = toCurl(body, location.origin)
  const clear = (field: keyof Problems) => setProblems((now) => ({ ...now, [field]: undefined }))

  /** On phones the answer is below the form, or above the fold. Focus stays where it is. */
  const showAnswer = () => {
    const top = answer.current?.getBoundingClientRect().top ?? 0
    if (top >= 0 && top < innerHeight / 4) return
    answer.current?.scrollIntoView({ block: 'start' })
  }

  /** Send can be pressed before the team's models are known. It then waits for them. */
  const start = async () => {
    if (starting.current) return
    starting.current = true
    const first = model || (await team.load(key))?.[0]
    starting.current = false
    if (!first) return
    // Rendered at once, because the scroll below needs the answer's new height.
    flushSync(() => void send(key.trim(), { ...body, model: first }))
    showAnswer()
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (running) return stop()
    const found: Problems = {
      key: key.trim() ? undefined : 'Enter a team key.',
      model: !key.trim() || model || team.status !== 'loaded' ? undefined : 'This team may not use any model.',
      user: user.trim() ? undefined : 'Write a message to send.',
      maxTokens: limit === null || (Number.isInteger(limit) && limit > 0) ? undefined : 'Enter a whole number above 0, or nothing.',
    }
    setProblems(found)
    const invalid = (['key', 'model', 'user', 'maxTokens'] as const).find((field) => found[field])
    if (invalid) {
      // A folded field cannot take focus.
      if (invalid === 'maxTokens') flushSync(() => setOptionsOpen(true))
      return form.current?.querySelector<HTMLElement>(`[name="${invalid}"]`)?.focus()
    }
    void start()
  }

  const sendOnShortcut = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.repeat) return
    event.preventDefault()
    if (!running) form.current?.requestSubmit()
  }

  return (
    <>
      <PageHeader title="Playground" description="Send one request as a team and see who answers it and what it costs." />
      {state && !state.limiter_available && (
        <Notice state="caution" title="Redis is unavailable, so requests are refused">
          The gateway cannot check budgets without it. Sending works again once Redis is back.
        </Notice>
      )}
      <div className="grid items-start gap-4 md:grid-cols-[minmax(19rem,5fr)_minmax(0,7fr)] xl:grid-cols-[minmax(24rem,32rem)_minmax(0,1fr)]">
        <Panel title="Request" className={cn('flex flex-col [&>div]:grid [&>div]:flex-1', height)}>
          <form ref={form} onSubmit={submit} onKeyDown={sendOnShortcut} noValidate className="flex min-w-0 flex-col gap-4 [&>*]:min-w-0">
            <Input
              label="Team key"
              name="key"
              type="password"
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              spellCheck={false}
              value={key}
              hint="Forgotten when you leave this page. Requests count against the team's budget."
              error={problems.key ?? team.problem}
              onChange={(event) => {
                setKey(event.target.value)
                team.forget()
                clear('key')
              }}
              onPaste={(event) => {
                const input = event.currentTarget
                // The field has its new value once the event is over.
                setTimeout(() => void team.load(input.value))
              }}
              onBlur={() => void team.load(key)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.metaKey || event.ctrlKey) return
                event.preventDefault()
                void team.load(key)
              }}
            />
            <Select
              label="Model"
              name="model"
              value={model}
              disabled={team.models.length === 0}
              onValueChange={setChosen}
              error={problems.model}
              options={
                team.models.length > 0
                  ? team.models.map((id) => ({ value: id, label: id }))
                  : [{ value: '', label: PLACEHOLDER[team.status] }]
              }
            />
            <Textarea
              label="Your message"
              name="user"
              rows={6}
              // Takes the height that is left over.
              className="flex-1 grid-rows-[auto_minmax(0,1fr)] content-stretch [&>textarea]:min-h-32"
              value={user}
              error={problems.user}
              onChange={(event) => {
                setUser(event.target.value)
                clear('user')
              }}
            />
            <Disclosure title="Options" summary={optionsSummary({ system, maxTokens, stream })} open={optionsOpen} onToggle={setOptionsOpen}>
              <div className="grid gap-4">
                <Textarea label="System message (optional)" rows={2} value={system} onChange={(event) => setSystem(event.target.value)} />
                <Input
                  label="Max tokens"
                  name="maxTokens"
                  inputMode="numeric"
                  value={maxTokens}
                  hint="The longest answer allowed, reasoning included. Empty uses the gateway's default."
                  error={problems.maxTokens}
                  onChange={(event) => {
                    setMaxTokens(event.target.value)
                    clear('maxTokens')
                  }}
                />
                <label className="flex min-h-(--control-height) items-center gap-2">
                  <input type="checkbox" className="size-4 accent-ink" checked={stream} onChange={(event) => setStream(event.target.checked)} />
                  Stream the answer
                </label>
              </div>
            </Disclosure>
            <div className="border-t pt-4">
              <div className="flex items-center justify-end gap-3">
                <span className="text-sm text-ink-muted pointer-coarse:hidden">{isApple ? '⌘ Return' : 'Ctrl Enter'}</span>
                <Button type="submit" variant={running ? 'secondary' : 'primary'} className="min-w-24 max-sm:flex-1">
                  {running ? 'Stop' : 'Send'}
                </Button>
              </div>
            </div>
          </form>
        </Panel>
        <div ref={answer} tabIndex={-1} className={cn('flex min-w-0 flex-col gap-3 focus:outline-none', height)}>
          <Answer
            run={run}
            model={model}
            onStop={() => {
              stop()
              // The button goes away; keep the keyboard here.
              answer.current?.focus({ preventScroll: true })
            }}
            onEdit={() => form.current?.querySelector<HTMLElement>('[name="user"]')?.focus()}
          />
          <Disclosure title="The same request with curl">
            <div className="flex items-start justify-between gap-3 rounded-control bg-surface py-1 pr-1 pl-4">
              <pre tabIndex={0} aria-label="curl command" className="min-w-0 flex-1 overflow-x-auto py-2 text-sm">{curl}</pre>
              <CopyButton value={curl} label="curl command" />
            </div>
            <p className="mt-2 text-sm text-ink-muted">
              Set <code>TEAM_KEY</code> in your shell first. The key you typed is left out on purpose.
            </p>
          </Disclosure>
        </div>
      </div>
    </>
  )
}

function optionsSummary({ system, maxTokens, stream }: { system: string; maxTokens: string; stream: boolean }): string {
  const limit = maxTokens.trim() ? `${maxTokens.trim()} max tokens` : 'Default max tokens'
  return [limit, stream ? 'streamed' : 'sent whole', system.trim() && 'system message'].filter(Boolean).join(', ')
}

const PLACEHOLDER = {
  empty: 'Enter a team key first',
  loading: 'Loading models',
  loaded: 'No models for this team',
  failed: 'Not loaded',
}
