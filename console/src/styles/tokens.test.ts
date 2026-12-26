import { describe, expect, it } from 'vitest'
import { contrast, contrastOnGlass, distance, parseOklch, toLinearRgb } from '@/test/color'
import css from './tokens.css?raw'

/** Custom properties of every rule whose selector list includes `selector`, later ones winning. */
function declarations(selector: string): Map<string, string> {
  const found = new Map<string, string>()
  const topLevel = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{[\s\S]*?\n\}/g, '')
  for (const [, selectors = '', body = ''] of topLevel.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(',').some((candidate) => candidate.trim() === selector)) continue
    for (const [, name = '', value = ''] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) found.set(name, value)
  }
  return found
}

function theme(name: 'light' | 'dark') {
  const tokens = new Map([
    ...declarations(':root'),
    ...declarations('[data-theme]'),
    ...declarations(`[data-theme='${name}']`),
  ])
  const color = (token: string) => {
    let value = tokens.get(`--${token}`)
    for (let next; (next = /^var\((--[\w-]+)\)$/.exec(value ?? '')); ) value = tokens.get(next[1] ?? '')
    if (!value) throw new Error(`No token --${token}`)
    return parseOklch(value)
  }
  return { tokens, color }
}

const LINES = ['line-1', 'line-2', 'line-3', 'line-4', 'line-5', 'line-6']
const SIGNALS = ['signal-clear', 'signal-caution', 'signal-stop', 'signal-off']
const MAP = ['map-land', 'map-block', 'map-park', 'map-water', 'map-sand', 'map-road']
const SURFACES = ['panel', 'surface', 'surface-sunken', 'surface-hover', 'surface-selected']

describe.each(['light', 'dark'] as const)('%s theme', (name) => {
  const { tokens, color } = theme(name)

  it.each([
    ...SURFACES.flatMap((surface) => [['ink', surface], ['ink-muted', surface]]),
    ['on-action', 'action'],
    ['on-action', 'action-hover'],
    ['tooltip-ink', 'tooltip-bg'],
  ] as [string, string][])('text %s on %s is at least 4.5:1', (text, background) => {
    expect(contrast(color(text), color(background))).toBeGreaterThanOrEqual(4.5)
  })

  it.each(['ink', 'ink-muted', 'accent'].flatMap((text) => ['glass', 'glass-chip'].map((glass) => [text, glass] as [string, string])))(
    'text %s on %s is at least 4.5:1 over every part of the map',
    (text, glass) => {
      const [, fill = '', alpha = ''] = /^(oklch\([^/]+) \/ ([\d.]+)\)$/.exec(tokens.get(`--${glass}`) ?? '') ?? []
      for (const land of MAP) {
        expect(contrastOnGlass(color(text), parseOklch(`${fill})`), Number(alpha), color(land)), land).toBeGreaterThanOrEqual(4.5)
      }
    },
  )

  it('white icons on the places of the map are at least 4.5:1', () => {
    for (const place of ['app', 'gateway', 'store', 'idle', 'clear', 'stop']) {
      expect(contrast(color('on-action'), color(`place-${place}`)), place).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each(
    [...LINES, 'line-none', ...SIGNALS, 'focus', 'field-border', 'meter-fill'].flatMap((mark) =>
      ['panel', 'surface', 'surface-selected'].map((surface) => [mark, surface] as [string, string]),
    ),
  )('mark %s on %s is at least 3:1', (mark, surface) => {
    expect(contrast(color(mark), color(surface))).toBeGreaterThanOrEqual(3)
  })

  it('keeps every pair of lines apart, also for colour-blind readers', () => {
    for (const [index, one] of LINES.entries()) {
      for (const two of LINES.slice(index + 1)) {
        expect(distance(color(one), color(two), 'normal'), `${one} and ${two}`).toBeGreaterThanOrEqual(15)
        expect(distance(color(one), color(two), 'protan'), `${one} and ${two}`).toBeGreaterThanOrEqual(8)
        expect(distance(color(one), color(two), 'deutan'), `${one} and ${two}`).toBeGreaterThanOrEqual(8)
      }
    }
  })

  it('never lets a line look like a signal', () => {
    for (const line of LINES) {
      for (const signal of SIGNALS.slice(0, 3)) {
        expect(distance(color(line), color(signal), 'normal'), `${line} and ${signal}`).toBeGreaterThanOrEqual(10)
      }
    }
  })

  it('uses only colours an sRGB screen can show, so the numbers above hold', () => {
    for (const [token, value] of tokens) {
      if (!value.startsWith('oklch(') || value.includes('/')) continue
      for (const channel of toLinearRgb(parseOklch(value))) {
        expect(channel, token).toBeGreaterThan(-0.002)
        expect(channel, token).toBeLessThan(1.002)
      }
    }
  })
})
