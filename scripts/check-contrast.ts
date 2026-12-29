import { join } from 'node:path'

type Theme = 'light' | 'dark'
type Pair = [fg: string, bg: string]
type Group = { name: string; threshold: number; gated: boolean; pairs: Array<Pair> }

const themesPath = join(import.meta.dir, '..', 'packages', 'ui', 'src', 'palette.css')

const groups: Array<Group> = [
  {
    name: 'normal text',
    threshold: 4.5,
    gated: true,
    pairs: [
      ['ink', 'paper'],
      ['ink-2', 'paper'],
      ['ink', 'surface'],
      ['ink-2', 'surface'],
      ['paper', 'ink'],
      ['surface', 'ink'],
      ['surface', 'ink-hover'],
      ['ink', 'surface-pressed'],
      ['ink-2', 'surface-pressed'],
      ['bad', 'surface-2'],
      ['on-iris', 'iris'],
      ['on-iris', 'iris-pressed'],
      ['iris', 'paper'],
      ['iris', 'surface'],
      ['iris', 'iris-wash'],
      ['ink', 'iris-wash'],
      ['ink-3', 'iris-wash'],
      ['bad', 'iris-wash'],
      ['bad', 'paper'],
      ['bad', 'surface'],
      ['ok', 'paper'],
      ['ok', 'surface'],
      ['ink-2', 'surface-2'],
      ['ink', 'heat-1'],
      ['ink', 'heat-2'],
      ['surface', 'heat-3'],
      ['surface', 'heat-4'],
      ['term-ink', 'term-bg'],
    ],
  },
  {
    name: 'large text',
    threshold: 3,
    gated: true,
    pairs: [
      ['ink', 'paper'],
      ['ink-2', 'paper'],
      ['paper', 'ink'],
    ],
  },
  { name: 'focus ring', threshold: 3, gated: true, pairs: [['iris', 'paper'], ['iris', 'surface'], ['iris', 'surface-2']] },
  { name: 'field boundary', threshold: 3, gated: true, pairs: [['field-edge', 'paper'], ['field-edge', 'surface'], ['field-edge', 'surface-2']] },
  {
    name: 'label text (13px)',
    threshold: 4.5,
    gated: true,
    pairs: [
      ['ink-3', 'paper'],
      ['ink-3', 'surface'],
      ['ink-3', 'surface-2'],
    ],
  },
]

export function parseThemes(css: string): Record<Theme, Record<string, string>> {
  const result: Record<Theme, Record<string, string>> = { light: {}, dark: {} }
  for (const block of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selector = block[1] ?? ''
    const body = (block[2] ?? '').replaceAll(/\/\*[\s\S]*?\*\//g, '')
    const theme: Theme | undefined = selector.includes('[data-theme="dark"]')
      ? 'dark'
      : selector.includes('[data-theme="light"]')
        ? 'light'
        : undefined
    if (!theme) {continue}
    for (const decl of body.matchAll(/--bangent-color-([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      result[theme][decl[1]] = (decl[2]).trim()
    }
  }
  return result
}

function channels(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!match) {throw new Error(`Expected a #RRGGBB colour, got "${hex}". Gated pairs must use opaque hex values.`)}
  const value = Number.parseInt(match[1], 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

function linear(channel: number): number {
  const s = channel / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex)
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

export function contrast(a: string, b: string): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

if (import.meta.main) {
  const themes = parseThemes(await Bun.file(themesPath).text())
  let failures = 0
  let checked = 0
  for (const theme of ['light', 'dark'] as const) {
    const vars = themes[theme]
    process.stdout.write(`\n${theme}\n`)
    for (const group of groups) {
      process.stdout.write(`  ${group.name} (≥ ${group.threshold.toFixed(1)}${group.gated ? '' : ', not gated'})\n`)
      for (const [fg, bg] of group.pairs) {
        const fgValue = vars[fg]
        const bgValue = vars[bg]
        if (!fgValue || !bgValue) {throw new Error(`Missing --bangent-color-${fgValue ? bg : fg} in ${theme} theme`)}
        const ratio = contrast(fgValue, bgValue)
        const pass = ratio >= group.threshold
        if (group.gated) {
          checked += 1
          if (!pass) {failures += 1}
        }
        const verdict = group.gated ? (pass ? 'PASS' : 'FAIL') : pass ? 'ok' : 'low'
        process.stdout.write(`    ${`${fg}/${bg}`.padEnd(18)} ${ratio.toFixed(2).padStart(6)}  ${verdict}\n`)
      }
    }
  }
  process.stdout.write(`\n${checked - failures}/${checked} gated pairs pass\n`)
  if (failures > 0) {process.exit(1)}
}
