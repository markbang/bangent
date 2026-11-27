import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  defaultFilesRoot,
  ignoredDirectories,
  InvalidFileQueryError,
  listFiles,
  maxFiles,
  maxScannedEntries,
  repositoryRoot,
} from '../server/files/list-files'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tree(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'bangent-files-'))
  tempDirs.push(root)
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), '')
  }
  return root
}

describe('listFiles', () => {
  test('the limits are explicit', () => {
    expect(maxFiles).toBe(50)
    expect(maxScannedEntries).toBe(5_000)
    expect([...ignoredDirectories].sort()).toEqual(['.data', '.git', 'dist', 'node_modules'])
  })

  test('returns POSIX paths relative to the root and skips the ignored directories anywhere', () => {
    const root = tree([
      'README.md',
      'src/app.ts',
      'node_modules/pkg/index.js',
      'dist/out.js',
      '.git/HEAD',
      '.data/bangent.sqlite',
      'packages/ui/node_modules/x.js',
      'packages/ui/dist/y.js',
      'packages/ui/src/button.tsx',
    ])
    expect(listFiles('', { root })).toEqual(['README.md', 'src/app.ts', 'packages/ui/src/button.tsx'])
  })

  test('filters by a case-insensitive substring of the path', () => {
    const root = tree(['AGENTS.md', 'docs/agents.md', 'src/chat/chat-page.tsx', 'src/other.ts'])
    expect(listFiles('AGENT', { root })).toEqual(['AGENTS.md', 'docs/agents.md'])
    expect(listFiles('chat/CHAT', { root })).toEqual(['src/chat/chat-page.tsx'])
    expect(listFiles('zzz-nothing', { root })).toEqual([])
  })

  test('over 50 matches, keeps the 50 shortest paths, ties broken by path', () => {
    const names = Array.from({ length: 60 }, (_, index) => `${'d/'.repeat(index % 3)}f${String(index).padStart(2, '0')}.txt`)
    const root = tree(names)
    const expected = [...names].sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).slice(0, 50)
    expect(listFiles('', { root })).toEqual(expected)
    expect(listFiles('', { root })).toHaveLength(50)
  })

  test('the default root is the repository, unless BANGENT_FILES_ROOT names another', () => {
    expect(existsSync(join(repositoryRoot, 'AGENTS.md'))).toBe(true)
    expect(existsSync(join(repositoryRoot, 'apps', 'web', 'server.ts'))).toBe(true)
    expect(defaultFilesRoot()).toBe(process.env.BANGENT_FILES_ROOT ?? repositoryRoot)
    expect(listFiles('AGENTS', { root: repositoryRoot })).toContain('AGENTS.md')
  })

  test('the scan is bounded', () => {
    const root = tree(Array.from({ length: 30 }, (_, index) => `f${index}.txt`))
    expect(listFiles('', { root, scanLimit: 10 })).toHaveLength(10)
  })

  test('directories count toward the scan bound, so a tree of empty directories stops', () => {
    const root = tree(['z.txt'])
    for (let index = 0; index < 200; index++) mkdirSync(join(root, `d${String(index).padStart(3, '0')}`, 'deeper', 'still'), { recursive: true })
    for (const ignored of ignoredDirectories) mkdirSync(join(root, ignored, 'inside'), { recursive: true })

    expect(listFiles('', { root, scanLimit: 20 })).toEqual([])
    expect(listFiles('', { root, scanLimit: 200 })).toEqual([])
    expect(listFiles('', { root, scanLimit: 201 })).toEqual(['z.txt'])
  })

  test('rejects absolute paths and .. segments without resolving them', () => {
    const root = tree(['a.txt'])
    for (const query of ['../', '..', 'src/../..', '/etc/passwd', 'C:\\Windows', '..\\secret']) {
      expect(() => listFiles(query, { root })).toThrow(InvalidFileQueryError)
    }
    expect(listFiles('a..txt', { root })).toEqual([])
  })

  test('symlinks are never returned or followed, so an escape lists nothing outside', () => {
    const outside = tree(['secret.txt', 'nested/secret-too.txt'])
    const root = tree(['inside.txt'])
    symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'))
    symlinkSync(outside, join(root, 'escape'))
    expect(listFiles('', { root })).toEqual(['inside.txt'])
    expect(listFiles('secret', { root })).toEqual([])
  })

  test('a missing root lists nothing', () => {
    expect(listFiles('', { root: join(tmpdir(), `bangent-missing-${crypto.randomUUID()}`) })).toEqual([])
  })
})
