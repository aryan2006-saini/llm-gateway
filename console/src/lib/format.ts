const LOCALE = 'en-US'
const integer = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 })
const compact = new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 1 })
const cents = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const clock = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

/**
 * Dollars. From $1 up, cents. Below that, three significant digits, because one
 * call can cost a hundredth of a cent and "$0.00" would say it was free.
 */
export function formatUsd(usd: number): string {
  const size = Math.abs(usd)
  const sign = usd < 0 ? '\u2212' : ''
  if (size === 0) return '$0'
  if (size < 0.000001) return `${sign}<$0.000001`
  if (size >= 0.9995) return `${sign}$${cents.format(size)}`
  const places = Math.min(6, 2 - Math.floor(Math.log10(size)))
  const [whole, fraction = ''] = size.toFixed(places).split('.')
  return `${sign}$${whole}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`
}

/** 1,234 */
export const formatCount = (n: number) => integer.format(n)

/** 1,234 up to ten thousand, then 12.3K and 1.2M. */
export const formatTokens = (n: number) => (Math.abs(n) < 10_000 ? integer.format(n) : compact.format(n))

/** 0.4 ms, 840 ms, 1.24 s, 2 min 5 s */
export function formatMs(ms: number): string {
  if (ms < 9.95) return `${Number(ms.toFixed(1))} ms`
  if (ms < 999.5) return `${Math.round(ms)} ms`
  if (ms < 59_995) return `${(ms / 1000).toFixed(2)} s`
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

/** "now", "12 s ago", "3 min ago", "2 h ago", "4 d ago" */
export function formatAgo(at: number, now: number): string {
  const seconds = Math.floor((now - at) / 1000)
  if (seconds < 1) return 'now'
  if (seconds < 60) return `${seconds} s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`
  return `${Math.floor(seconds / 86_400)} d ago`
}

/** 14:03:27, local time */
export const formatClock = (at: number) => clock.format(at)

/** 0.42 becomes 42%. Never rounds up to 100% or down to 0%. */
export function formatShare(share: number): string {
  if (share > 0 && share < 0.01) return '<1%'
  if (share > 0.99 && share < 1) return '>99%'
  return `${Math.round(share * 100)}%`
}
