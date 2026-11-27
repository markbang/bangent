import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkServerBoundary } from '../../../scripts/check-server-boundary'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'bangent-boundary-'))
  tempDirs.push(root)
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), source)
  }
  return root
}

describe('server boundary', () => {
  test('the repository has no violations', () => {
    expect(checkServerBoundary()).toEqual([])
  })

  test('flags client imports of server modules, static and dynamic', () => {
    const root = fixture({
      'apps/web/server/app.ts': 'export const app = 1\n',
      'apps/web/src/routes/a.tsx': "import { app } from '../../server/app'\nexport default app\n",
      'apps/web/src/b.ts': "export const load = () => import('../server/app')\n",
      'packages/ui/src/c.ts': "export * from '../../../apps/web/server/app'\n",
      'apps/web/src/ok.ts': "import { join } from 'node:path'\nexport const ok = join\n",
    })
    expect(checkServerBoundary(root).map(({ file, specifier }) => `${file} -> ${specifier}`).sort()).toEqual([
      'apps/web/src/b.ts -> ../server/app',
      'apps/web/src/routes/a.tsx -> ../../server/app',
      'packages/ui/src/c.ts -> ../../../apps/web/server/app',
    ])
  })

  test('only the E2B provider may import the E2B SDK', () => {
    const root = fixture({
      'apps/web/server/chat/e2b-provider.ts': "import { Sandbox } from 'e2b'\nexport { Sandbox }\n",
      'apps/web/server/app.ts': "import { Sandbox } from '@e2b/code-interpreter'\nexport { Sandbox }\n",
    })
    expect(checkServerBoundary(root)).toEqual([
      expect.objectContaining({ file: 'apps/web/server/app.ts', specifier: '@e2b/code-interpreter' }),
    ])
  })
})
