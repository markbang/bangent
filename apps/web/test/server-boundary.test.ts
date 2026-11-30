import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkServerBoundary } from '../../../scripts/check-server-boundary'

const tempDirs: Array<string> = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {rmSync(dir, { recursive: true, force: true })}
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
      'packages/server/src/app.ts': 'export const app = 1\n',
      'apps/web/src/routes/a.tsx': "import { app } from '../../../../packages/server/src/app'\nexport default app\n",
      'apps/web/src/b.ts': "export const load = () => import('../../../packages/server/src/app')\n",
      'packages/ui/src/c.ts': "export * from '../../server/src/app'\n",
      'apps/web/src/ok.ts': "import { join } from 'node:path'\nexport const ok = join\n",
    })
    expect(checkServerBoundary(root).map(({ file, specifier }) => `${file} -> ${specifier}`).sort()).toEqual([
      'apps/web/src/b.ts -> ../../../packages/server/src/app',
      'apps/web/src/routes/a.tsx -> ../../../../packages/server/src/app',
      'packages/ui/src/c.ts -> ../../server/src/app',
    ])
  })

  test('runtime code imports only the builtins Bun has no API for', () => {
    const root = fixture({
      'packages/server/src/app.ts': "import { createHash } from 'node:crypto'\nimport { join } from 'node:path'\nexport const app = [createHash, join]\n",
      'apps/web/static.ts': "import { gzipSync } from 'node:zlib'\nexport const gzip = gzipSync\n",
    })
    expect(checkServerBoundary(root).map(({ file, specifier }) => `${file} -> ${specifier}`).sort()).toEqual([
      'apps/web/static.ts -> node:zlib',
      'packages/server/src/app.ts -> node:crypto',
    ])
  })

  test('the protocol and SDK import only each other at run time', () => {
    const root = fixture({
      'packages/protocol/src/index.ts': "import type { Foreign } from 'some-package'\nexport * from './paths'\nexport type M = Foreign\n",
      'packages/protocol/src/paths.ts': 'export const paths = {}\n',
      'packages/sdk/src/index.ts': "import { paths } from '@bangent/protocol'\nimport { z } from 'zod'\nexport { paths, z }\n",
      'packages/sdk/src/web.ts': "import { useState } from 'react'\nexport { useState }\n",
    })
    expect(checkServerBoundary(root).map(({ file, specifier }) => `${file} -> ${specifier}`).sort()).toEqual([
      'packages/sdk/src/index.ts -> zod',
      'packages/sdk/src/web.ts -> react',
    ])
  })
})
