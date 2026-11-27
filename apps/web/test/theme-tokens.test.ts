import { describe, expect, test } from 'bun:test'
import { join, relative } from 'node:path'
import { contrast, parseThemes } from '../../../scripts/check-contrast'

const root = join(import.meta.dir, '..', '..', '..')
const uiSrc = join(root, 'packages', 'ui', 'src')
const webSrc = join(root, 'apps', 'web', 'src')
const themesCss = await Bun.file(join(uiSrc, 'themes.css')).text()
const tokensTs = await Bun.file(join(uiSrc, 'tokens.stylex.ts')).text()
const tokensJson = await Bun.file(join(root, 'docs', 'design', 'tokens.json')).json()

async function sources(): Promise<{ path: string; text: string }[]> {
  const result: { path: string; text: string }[] = []
  for (const dir of [webSrc, uiSrc]) {
    for await (const file of new Bun.Glob('**/*.{ts,tsx}').scan(dir)) {
      const path = join(dir, file)
      result.push({ path: relative(root, path), text: await Bun.file(path).text() })
    }
  }
  return result
}

function offenders(files: { path: string; text: string }[], pattern: RegExp): string[] {
  return files.flatMap(({ path, text }) =>
    text.split('\n').flatMap((line, index) => (pattern.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : [])),
  )
}

const kebab = (name: string) => name.replace(/([A-Z])/g, '-$1').replace(/(\d+)/g, '-$1').toLowerCase()

function themeBlock(theme: 'light' | 'dark'): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const block of themesCss.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!(block[1] ?? '').includes(`[data-theme="${theme}"]`)) continue
    for (const decl of (block[2] ?? '').matchAll(/--bangent-color-([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      vars[decl[1] as string] = (decl[2] as string).trim()
    }
  }
  return vars
}

function tokenGroup(name: string): Record<string, string> {
  const match = new RegExp(`export const ${name} = stylex\\.define(?:Vars|Consts)\\(\\{([^}]*)\\}\\)`).exec(tokensTs)
  if (!match) throw new Error(`tokens.stylex.ts has no export "${name}"`)
  const group: Record<string, string> = {}
  for (const entry of (match[1] as string).matchAll(/(\w+): '([^']*)'/g)) group[entry[1] as string] = entry[2] as string
  return group
}

const normalize = (value: string) => value.replace(/\s+/g, '').toUpperCase()
const px = (value: number) => `${value}px`

describe('theme tokens', () => {
  test('no colour literals in ts/tsx; themes.css is the only palette source', async () => {
    expect(offenders(await sources(), /(^|[^\w&])#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(/i)).toEqual([])
  })

  test('no px literals in ts/tsx outside tokens.stylex.ts', async () => {
    const files = (await sources()).filter(({ path }) => !path.endsWith('tokens.stylex.ts'))
    expect(offenders(files, /\b\d+(\.\d+)?px\b/)).toEqual([])
  })

  test('themes.css defines every stable variable for light and dark', () => {
    expect(themesCss).toContain('[data-theme="light"]')
    expect(themesCss).toContain('[data-theme="dark"]')
    const required = Object.keys(tokensJson.color.light).map(kebab)
    for (const theme of ['light', 'dark'] as const) {
      expect(Object.keys(themeBlock(theme)).sort()).toEqual([...required].sort())
    }
  })

  test('13px label text meets 4.5:1', () => {
    const themes = parseThemes(themesCss)
    for (const theme of ['light', 'dark'] as const) {
      for (const bg of ['paper', 'surface', 'surface-2']) {
        const ink3 = themes[theme]['ink-3']
        const background = themes[theme][bg]
        if (!ink3 || !background) throw new Error(`themes.css is missing ink-3 or ${bg} in ${theme}`)
        expect(contrast(ink3, background)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  test('tokens.json colours match themes.css', () => {
    for (const theme of ['light', 'dark'] as const) {
      const css = themeBlock(theme)
      for (const [name, value] of Object.entries(tokensJson.color[theme] as Record<string, string>)) {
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
      const json = tokensJson[group] as Record<string, number>
      expect(tokenGroup(group)).toEqual(Object.fromEntries(Object.entries(json).map(([k, v]) => [k, px(v)])))
    }
    expect(tokenGroup('shadow')).toEqual(tokensJson.shadow)
    expect(tokenGroup('motion')).toEqual(tokensJson.motion)
    expect(tokenGroup('breakpoint')).toEqual(
      Object.fromEntries(
        Object.entries(tokensJson.breakpoint as Record<string, number>).map(([k, v]) => [k, `@media (max-width: ${px(v - 1)})`]),
      ),
    )
    expect(tokenGroup('focus')).toEqual({ width: px(tokensJson.focus.width), offset: px(tokensJson.focus.offset) })

    const typeTokens = tokenGroup('type')
    expect(typeTokens.font).toBe(tokensJson.type.font.ui)
    expect(typeTokens.monoFont).toBe(tokensJson.type.font.mono)
    for (const [step, spec] of Object.entries(tokensJson.type as Record<string, Record<string, number | string>>)) {
      if (step === 'font') continue
      expect(typeTokens[`${step}Size`]).toBe(px(spec.size as number))
      expect(typeTokens[`${step}LineHeight`]).toBe(String(spec.lineHeight))
      if (spec.tracking !== undefined) expect(typeTokens[`${step}Tracking`]).toBe(String(spec.tracking))
      if (spec.weight !== undefined) expect(typeTokens[`${step}Weight`]).toBe(String(spec.weight))
    }
  })
})
