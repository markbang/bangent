import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

const srcDir = join(import.meta.dir, '..', 'src')
const transpiler = new Bun.Transpiler({ loader: 'tsx' })

async function importsOf(relativePath: string): Promise<Array<string>> {
  const source = await Bun.file(join(srcDir, relativePath)).text()
  return transpiler.scanImports(source).map((entry) => entry.path)
}

const forbidden = (path: string) => path.startsWith('@ui-sdk/')

describe('apps/web widget ownership', () => {
  test('routes/_chat.index.tsx renders the local ChatPage and no widget library', async () => {
    const imports = await importsOf('routes/_chat.index.tsx')
    expect(imports.filter(forbidden)).toEqual([])
    expect(imports).toContain('../chat/chat-page')
  })

  for (const file of ['routes/theme.tsx', 'chat/chat-page.tsx']) {
    test(`${file} imports widgets only from @bangent/ui`, async () => {
      const imports = await importsOf(file)
      expect(imports.filter(forbidden)).toEqual([])
      expect(imports).toContain('@bangent/ui')
    })
  }

  test('/theme is a registered route', async () => {
    const tree = await Bun.file(join(srcDir, 'routeTree.gen.ts')).text()
    expect(tree).toContain("path: '/theme'")
  })

  test('/usage is a registered route whose page takes widgets only from @bangent/ui', async () => {
    const tree = await Bun.file(join(srcDir, 'routeTree.gen.ts')).text()
    expect(tree).toContain("path: '/usage'")
    expect(await importsOf('routes/usage.tsx')).toContain('../usage/usage-page')
    expect((await importsOf('usage/usage-page.tsx')).filter(forbidden)).toEqual([])
    expect((await importsOf('usage/heatmap.tsx')).filter(forbidden)).toEqual([])
  })

  test('/settings is a registered route whose page takes widgets only from @bangent/ui', async () => {
    const tree = await Bun.file(join(srcDir, 'routeTree.gen.ts')).text()
    expect(tree).toContain("path: '/settings'")
    expect(await importsOf('routes/settings.tsx')).toContain('../settings/settings-page')
    expect(await importsOf('settings/settings-page.tsx')).toContain('@bangent/ui')
  })

  test('/s/$sessionId is a registered route that renders ChatPage', async () => {
    const tree = await Bun.file(join(srcDir, 'routeTree.gen.ts')).text()
    expect(tree).toContain("path: '/s/$sessionId'")
    expect(await importsOf('routes/_chat.s.$sessionId.tsx')).toContain('../chat/chat-page')
  })

  test('route and chat files render no native interactive widgets', async () => {
    const files = [
      ...(await Array.fromAsync(new Bun.Glob('routes/**/*.tsx').scan(srcDir))),
      ...(await Array.fromAsync(new Bun.Glob('chat/**/*.tsx').scan(srcDir))),
      ...(await Array.fromAsync(new Bun.Glob('settings/**/*.tsx').scan(srcDir))),
    ]
    expect(files).toContain('chat/composer.tsx')
    expect(files).toContain('settings/settings-page.tsx')
    const offenders: Array<string> = []
    for (const file of files) {
      const source = await Bun.file(join(srcDir, file)).text()
      for (const match of source.matchAll(/<(button|input|select|textarea|dialog)\b|role="(menu|listbox|dialog)"/g)) {
        offenders.push(`${file}: ${match[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })

  test('no apps/web source imports UI SDK directly', async () => {
    const files = await Array.fromAsync(new Bun.Glob('**/*.{ts,tsx}').scan(srcDir))
    const offenders: Array<string> = []
    for (const file of files) {
      for (const path of await importsOf(file)) {
        if (forbidden(path)) {offenders.push(`${file} -> ${path}`)}
      }
    }
    expect(offenders).toEqual([])
  })
})
