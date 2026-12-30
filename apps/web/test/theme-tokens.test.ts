import { describe, expect, test } from 'bun:test'
import { join, relative } from 'node:path'
import tokensJson from '../../../docs/design/tokens.json'
import { contrast, parseThemes } from '../../../scripts/check-contrast'
import { paletteCss } from '../../../scripts/theme-colors'

const root = join(import.meta.dir, '..', '..', '..')
const uiSrc = join(root, 'packages', 'ui', 'src')
const webSrc = join(root, 'apps', 'web', 'src')
const themesCss = await Bun.file(join(uiSrc, 'palette.css')).text()
const tokensTs = await Bun.file(join(uiSrc, 'tokens.stylex.ts')).text()
const themes = parseThemes(themesCss)

async function sources(): Promise<Array<{ path: string; text: string }>> {
  const result: Array<{ path: string; text: string }> = []
  for (const dir of [webSrc, uiSrc]) {
    for await (const file of new Bun.Glob('**/*.{ts,tsx}').scan(dir)) {
      const path = join(dir, file)
      result.push({ path: relative(root, path), text: await Bun.file(path).text() })
    }
  }
  return result
}

function offenders(files: Array<{ path: string; text: string }>, pattern: RegExp): Array<string> {
  return files.flatMap(({ path, text }) =>
    text.split('\n').flatMap((line, index) => (pattern.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : [])),
  )
}

const kebab = (name: string) => name.replaceAll(/([A-Z])/g, '-$1').replaceAll(/(\d+)/g, '-$1').toLowerCase()

function tokenGroup(name: string) {
  const match = new RegExp(`export const ${name} = (?:stylex\\.)?define(?:Vars|Consts)\\(\\{([^}]*)\\}(?: as const)?\\)`).exec(tokensTs)
  if (!match) {throw new Error(`tokens.stylex.ts has no export "${name}"`)}
  const group: Record<string, string> = {}
  for (const entry of (match[1]).matchAll(/(\w+): '([^']*)'/g)) {group[entry[1]] = entry[2]}
  return group
}

const normalize = (value: string) => value.replaceAll(/\s+/g, '').toUpperCase()
const px = (value: number) => `${value}px`

describe('theme tokens', () => {
  test('the shipped palette includes every theme mode from the manifest (bun run theme:colors)', () => {
    expect(themesCss).toBe(paletteCss())
  })

  test('components use colour tokens instead of colour literals', async () => {
    expect(offenders(await sources(), /(^|[^\w&])#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(/i)).toEqual([])
  })

  test('no px literals in ts/tsx outside tokens.stylex.ts', async () => {
    const files = (await sources()).filter(({ path }) => !path.endsWith('tokens.stylex.ts'))
    expect(offenders(files, /\b\d+(\.\d+)?px\b/)).toEqual([])
  })

  test('the palette defines every stable variable for light and dark', () => {
    expect(themesCss).toContain('[data-theme="light"]')
    expect(themesCss).toContain('[data-theme="dark"]')
    const required = Object.keys(tokensJson.color.light).map(kebab)
    for (const theme of ['light', 'dark'] as const) {
      expect(Object.keys(themes[theme]).sort()).toEqual([...required].sort())
    }
  })

  test('13px label text meets 4.5:1', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const bg of ['paper', 'surface', 'surface-2']) {
        const ink3 = themes[theme]['ink-3']
        const background = themes[theme][bg]
        if (!ink3 || !background) {throw new Error(`palette.css is missing ink-3 or ${bg} in ${theme}`)}
        expect(contrast(ink3, background)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  test('ink hierarchy and surface steps remain distinct in both themes', () => {
    for (const mode of ['light', 'dark'] as const) {
      const c = themes[mode]
      const layers = mode === 'light'
        ? [c.surface, c.paper, c['surface-2'], c['surface-pressed']]
        : [c.paper, c.surface, c['surface-2'], c['surface-pressed']]
      for (const [i, layer] of layers.entries()) {
        if (i) {
          expect(contrast(layer, layers[i - 1])).toBeGreaterThan(1.05)
          expect(contrast(layer, c.ink)).toBeLessThan(contrast(layers[i - 1], c.ink))
        }
        const primary = contrast(c.ink, layer)
        const secondary = contrast(c['ink-2'], layer)
        const muted = contrast(c['ink-3'], layer)
        expect(primary / secondary).toBeGreaterThan(1.35)
        expect(secondary / muted).toBeGreaterThan(1.35)
        expect(muted).toBeGreaterThanOrEqual(4.5)
        expect(contrast(c.hairline, layer)).toBeLessThan(contrast(c['field-edge'], layer))
      }
    }
  })

  test('each elevation resolves in its own theme, including nested scopes', () => {
    const aliases = tokenGroup('shadow')
    for (const mode of ['light', 'dark'] as const) {
      const elevations = tokensJson.elevation[mode]
      const scope = themesCss.split(`[data-theme="${mode}"] {`)[1]?.split('}')[0]
      expect(Object.keys(elevations).sort()).toEqual(Object.keys(aliases).sort())
      expect(new Set(Object.values(elevations)).size).toBe(3)
      for (const name of ['lift', 'menu', 'dialog'] as const) {
        expect(aliases[name]).toBe(`var(--bangent-shadow-${name})`)
        expect(elevations[name]).not.toBe('none')
        expect(elevations[name]).not.toBe(tokensJson.elevation[mode === 'light' ? 'dark' : 'light'][name])
        expect(scope).toContain(`--bangent-shadow-${name}: ${elevations[name]};`)
      }
    }
  })

  test('tokens.json colours match the generated CSS variables', () => {
    for (const theme of ['light', 'dark'] as const) {
      const css = themes[theme]
      for (const [name, value] of Object.entries(tokensJson.color[theme])) {
        expect(`${name}=${normalize(css[kebab(name)] ?? 'missing')}`).toBe(`${name}=${normalize(value)}`)
      }
    }
  })

  test('tokens.stylex.ts colours alias the stable variables', () => {
    const expected = Object.fromEntries(
      Object.keys(tokensJson.color.light).map((name) => [name, `var(--bangent-color-${kebab(name)})`]),
    )
    expect(tokenGroup('color')).toEqual(expected)
  })

  test('tokens.stylex.ts mirrors tokens.json', () => {
    const names = ['xs', 'sm', 'md', 'lg', 'xl', 'x2l', 'x3l', 'x4l']
    expect(tokenGroup('space')).toEqual(Object.fromEntries(tokensJson.space.map((v: number, i: number) => [names[i], px(v)])))
    for (const group of ['radius', 'size', 'border'] as const) {
      const json = tokensJson[group]
      expect(tokenGroup(group)).toEqual(Object.fromEntries(Object.entries(json).map(([k, v]) => [k, px(v)])))
    }
    expect(tokenGroup('shadow')).toEqual(tokensJson.shadow)
    expect(tokenGroup('motion')).toEqual(tokensJson.motion)
    expect(tokenGroup('breakpoint')).toEqual(
      Object.fromEntries(
        Object.entries(tokensJson.breakpoint).map(([k, v]) => [k, `@media (max-width: ${px(v - 1)})`]),
      ),
    )
    expect(tokenGroup('pointer')).toEqual(tokensJson.pointer)
    expect(tokenGroup('focus')).toEqual({ width: px(tokensJson.focus.width), offset: px(tokensJson.focus.offset) })

    const typeTokens = tokenGroup('type')
    const { font, ...steps } = tokensJson.type
    for (const [step, spec] of Object.entries(steps)) {
      expect(typeTokens[`${step}Size`]).toBe(`${Number(spec.size) / 16}rem`)
      expect(typeTokens[`${step}LineHeight`]).toBe(String(spec.lineHeight))
      if ('tracking' in spec) {expect(typeTokens[`${step}Tracking`]).toBe(String(spec.tracking))}
      if ('weight' in spec) {expect(typeTokens[`${step}Weight`]).toBe(String(spec.weight))}
    }
    expect(typeTokens.font).toBe(font.ui)
    expect(typeTokens.monoFont).toBe(font.mono)
  })
})
