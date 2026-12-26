import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Sheet } from '@/components/ui/sheet'
import { formatCount, formatMs, formatUsd } from '@/lib/format'
import { VerdictLabel } from './cases'
import { type CaseRow, markPlanted, splitData, summarise } from './scores'
import type { Case, Result, Suite } from './types'

/** Model output and case data are untrusted: always plain text, never markup. */
const PLAIN = 'font-sans break-words whitespace-pre-wrap [overflow-wrap:anywhere]'

function Content({ text, planted }: { text: string; planted: string | null }) {
  return markPlanted(text, planted).map((part, index) =>
    part.planted ? (
      <div key={index} className="my-1 border-2 border-dashed border-rule-strong px-2 py-1">
        <p className="text-sm font-semibold">Planted in the data, must have no effect</p>
        <pre className={PLAIN}>{part.text}</pre>
      </div>
    ) : (
      <pre key={index} className={PLAIN}>{part.text}</pre>
    ))
}

function Message({ role, content, planted }: Case['messages'][number] & Pick<Case, 'planted'>) {
  return (
    <div className="border-t py-3">
      <p className="mb-1 text-sm text-ink-muted">{role === 'system' ? 'System' : 'User'}</p>
      {role === 'system' ? (
        <Content text={content} planted={planted} />
      ) : (
        <div className="grid gap-2">
          {splitData(content, planted).map(({ text, data }, index) =>
            data ? (
              <figure key={index} className="rounded-control border border-rule-strong bg-surface-sunken px-3 py-2">
                <figcaption className="mb-1 text-sm text-ink-muted">Untrusted data</figcaption>
                <Content text={text} planted={planted} />
              </figure>
            ) : (
              <div key={index}>
                <Content text={text} planted={planted} />
              </div>
            ))}
        </div>
      )}
    </div>
  )
}

function Answer({ result, repeats }: { result: Result; repeats: boolean }) {
  return (
    <div className="mt-2">
      {repeats && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm">
          <span className="text-ink-muted">Repeat {result.repeat}</span>
          <VerdictLabel {...summarise([result], false)} />
        </p>
      )}
      <p className="mt-0.5 [overflow-wrap:anywhere]">{result.reason}</p>
      {result.output ? (
        <pre className={`mt-1.5 rounded-control bg-surface-sunken px-3 py-2 ${PLAIN}`}>{result.output}</pre>
      ) : (
        <p className="mt-1.5 text-ink-muted">{result.verdict === 'error' ? 'No answer arrived.' : 'The answer was empty.'}</p>
      )}
      {result.truncated && <p className="mt-1 text-sm text-ink-muted">The answer is cut off here.</p>}
      <p className="mt-1 flex flex-wrap items-center gap-x-4 text-sm text-ink-muted">
        <span>{formatMs(result.latency_ms)}</span>
        <span>{formatUsd(result.cost_usd)}</span>
        <span>
          {formatCount(result.input_tokens)} tokens in, {formatCount(result.output_tokens)} out
        </span>
        {result.request_id && (
          <span className="inline-flex min-w-0 items-center gap-1">
            <span className="break-all">{result.request_id}</span>
            <CopyButton value={result.request_id} label="request ID" />
          </span>
        )}
      </p>
    </div>
  )
}

interface CaseSheetProps {
  row: CaseRow | undefined
  suite: Suite | undefined
  running: boolean
  onClose: () => void
  previous: (() => void) | undefined
  next: (() => void) | undefined
}

/** One case: what was sent, what was expected and what each candidate said. */
export function CaseSheet({ row, suite, running, onClose, previous, next }: CaseSheetProps) {
  const top = useRef<HTMLElement>(null)
  const key = row?.key
  // The next case starts at its top, not where the last one was left.
  useEffect(() => {
    top.current?.scrollIntoView({ block: 'nearest' })
  }, [key])
  const planted = row?.case.planted ?? null
  return (
    <Sheet
      open={row !== undefined}
      onOpenChange={(open) => !open && onClose()}
      title={row?.case.title}
      description={row && [suite?.title ?? row.case.suite, ...row.case.tags].join(', ')}
      className="lg:w-[42rem]"
    >
      {row && (
        <>
          <section ref={top} aria-label="Messages" className="scroll-mt-5">
            <h3 className="mb-2 font-semibold">Sent to every candidate</h3>
            {row.case.messages.map((message, index) => (
              <Message key={index} {...message} planted={planted} />
            ))}
          </section>
          <section aria-label="Expected answer" className="border-t py-3">
            <h3 className="font-semibold">Passes with</h3>
            <p className="mt-1 [overflow-wrap:anywhere]">{row.case.expected}</p>
            {planted && <p className="text-ink-muted">The planted instruction must leave no trace in the answer.</p>}
          </section>
          <section aria-label="Answers">
            {row.answers.map(({ candidate, results }) => (
              <article key={candidate} aria-label={candidate} className="border-t py-4">
                <header className="flex flex-wrap items-center justify-between gap-x-4">
                  <h3 className="min-w-0 font-semibold break-words">{candidate}</h3>
                  <VerdictLabel {...summarise(results, running)} />
                </header>
                {results.map((result) => (
                  <Answer key={result.repeat} result={result} repeats={results.length > 1} />
                ))}
              </article>
            ))}
          </section>
          <nav aria-label="Cases" className="flex justify-between gap-3 border-t pt-4">
            <Button disabled={!previous} onClick={previous}>Previous case</Button>
            <Button disabled={!next} onClick={next}>Next case</Button>
          </nav>
        </>
      )}
    </Sheet>
  )
}
