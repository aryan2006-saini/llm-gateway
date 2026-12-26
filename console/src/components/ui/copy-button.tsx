import { Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from './button'

interface CopyButtonProps {
  value: string
  /** What is copied, such as "request ID". */
  label: string
  /** Shows "Copy" next to the icon. */
  showLabel?: boolean
}

export function CopyButton({ value, label, showLabel }: CopyButtonProps) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null)

  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(null), 2000)
    return () => clearTimeout(timer)
  }, [result])

  const copy = async () => {
    try {
      // Missing on plain http other than localhost.
      await navigator.clipboard.writeText(value)
      setResult('copied')
    } catch {
      setResult('failed')
    }
  }
  const text = result === 'copied' ? 'Copied' : result === 'failed' ? 'Copy failed' : 'Copy'

  return (
    <>
      <Button
        variant="quiet"
        size={showLabel ? 'sm' : 'icon'}
        className={showLabel ? undefined : 'size-(--control-height-sm)'}
        aria-label={showLabel ? undefined : `Copy ${label}`}
        onClick={() => void copy()}
      >
        {result === 'copied' ? <Check /> : <Copy />}
        {(showLabel || result === 'failed') && text}
      </Button>
      <span role="status" className="sr-only">
        {result === 'copied' && `Copied ${label}`}
        {result === 'failed' && `Could not copy ${label}`}
      </span>
    </>
  )
}
