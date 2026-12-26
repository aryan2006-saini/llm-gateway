/** Colour maths for the token tests: OKLCH to sRGB, WCAG contrast and colour-blind distance. */

type Triple = [number, number, number]

export function parseOklch(value: string): Triple {
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value)
  if (!match) throw new Error(`Not a plain oklch() colour: ${value}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function toLinearRgb([l, c, h]: Triple): Triple {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ]
}

const dot = ([a, b, c]: Triple, [x, y, z]: Triple) => a * x + b * y + c * z
const luminance = (rgb: Triple) => dot([0.2126, 0.7152, 0.0722], rgb)

export function contrast(one: Triple, two: Triple): number {
  const a = luminance(toLinearRgb(one)) + 0.05
  const b = luminance(toLinearRgb(two)) + 0.05
  return Math.max(a, b) / Math.min(a, b)
}

/** Contrast of `text` on a see-through `glass` over `behind`. Browsers mix in sRGB, not in linear light. */
export function contrastOnGlass(text: Triple, glass: Triple, alpha: number, behind: Triple): number {
  const encode = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
  const decode = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const channel = (color: Triple, i: number) => encode(Math.min(1, Math.max(0, toLinearRgb(color)[i]!)))
  const mixed = [0, 1, 2].map((i) => decode(alpha * channel(glass, i) + (1 - alpha) * channel(behind, i))) as Triple
  const a = luminance(toLinearRgb(text)) + 0.05
  const b = luminance(mixed) + 0.05
  return Math.max(a, b) / Math.min(a, b)
}

function toOklab(rgb: Triple): Triple {
  const l = Math.cbrt(dot([0.4122214708, 0.5363325363, 0.0514459929], rgb))
  const m = Math.cbrt(dot([0.2119034982, 0.6806995451, 0.1073969566], rgb))
  const s = Math.cbrt(dot([0.0883024619, 0.2817188376, 0.6299787005], rgb))
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

/** Machado, Oliveira and Fernandes (2009), full severity, on linear RGB. */
const VISION = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
} satisfies Record<string, [Triple, Triple, Triple]>

/** Distance in OKLab, times 100, as seen with the given vision. */
export function distance(one: Triple, two: Triple, vision: keyof typeof VISION): number {
  const seen = (color: Triple) => {
    const rgb = toLinearRgb(color)
    const clamp = (row: Triple) => Math.min(1, Math.max(0, dot(row, rgb)))
    const [r, g, b] = VISION[vision] as [Triple, Triple, Triple]
    return toOklab([clamp(r), clamp(g), clamp(b)])
  }
  const [a, b] = [seen(one), seen(two)]
  return 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}
