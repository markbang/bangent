import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

const srcDir = join(import.meta.dir, '..', 'src')
const transpiler = new Bun.Transpiler({ loader: 'tsx' })

async function importsOf(relativePath: string): Promise<string[]> {
  const source = await Bun.file(join(srcDir, relativePath)).text()
  return transpiler.scanImports(source).map((entry) => entry.path)
}

const forbidden = (path: string) => path.startsWith('@base-ui/react') || path.startsWith('@ui-sdk/')

describe('apps/web widget ownership', () => {
  test('index route imports widgets only from @bangent/ui', async () => {
    const imports = await importsOf('routes/index.tsx')
    expect(imports.filter(forbidden)).toEqual([])
    expect(imports).toContain('@bangent/ui')
  })

  test('no apps/web source imports Base UI or UI SDK directly', async () => {
    const files = await Array.fromAsync(new Bun.Glob('**/*.{ts,tsx}').scan(srcDir))
    const offenders: string[] = []
    for (const file of files) {
      for (const path of await importsOf(file)) {
        if (forbidden(path)) offenders.push(`${file} -> ${path}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
