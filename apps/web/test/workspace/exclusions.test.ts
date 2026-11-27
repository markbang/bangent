import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { WorkspaceError } from '../../server/workspace'
import { isGitignored, parseGitignore } from '../../server/workspace/gitignore'
import { cleanup, manifestPaths, open, storeEntries, tempBase, write } from './helpers'

afterEach(cleanup)

async function checkpointPaths(files: Record<string, string>, setup?: (project: string) => void) {
  const { project, data } = tempBase()
  write(project, files)
  setup?.(project)
  const ws = await open(data)
  const binding = await ws.bind('ws', project, 's1')
  const entry = await ws.checkpoint(binding, 'manual')
  return { entry, paths: manifestPaths(data, 'ws', entry.seq), ws, binding, project, data }
}

async function expectCode(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(WorkspaceError)
  expect((error as WorkspaceError).code).toBe(code as WorkspaceError['code'])
  return error as WorkspaceError
}

describe('default exclusions', () => {
  test('default names are pruned at the root and in a nested package, each counted once', async () => {
    const excluded = ['node_modules/a/index.js', 'dist/app.js', 'build/out.o', 'out/x', '.cache/c']
    const files: Record<string, string> = { 'src/main.ts': 'main' }
    for (const path of excluded) {
      files[path] = 'x'
      files[`packages/pkg/${path}`] = 'x'
    }
    files['packages/pkg/src/lib.ts'] = 'lib'
    files['src/build'] = 'a file named build'
    const { entry, paths } = await checkpointPaths(files)
    expect(paths).toEqual(['packages', 'packages/pkg', 'packages/pkg/src', 'packages/pkg/src/lib.ts', 'src', 'src/main.ts'])
    expect(entry.pruned).toBe(11)
    expect(entry.policy).toEqual({ source: 'default', exclude: ['node_modules', 'dist', 'build', 'out', '.cache'], respectGitignore: true })
  })

  test('excluded directories are never listed: an unreadable node_modules does not fail the checkpoint', async () => {
    const { paths } = await checkpointPaths({ 'a.ts': 'a', 'node_modules/x/y.js': 'y', '.git/HEAD': 'ref' }, (project) => {
      chmodSync(join(project, 'node_modules'), 0o000)
      chmodSync(join(project, '.git'), 0o000)
    })
    expect(paths).toEqual(['a.ts'])
  })

  test('.git at the root, as a submodule file and in a nested repository is excluded and never opened', async () => {
    const { paths, entry } = await checkpointPaths(
      {
        '.git/HEAD': 'ref: refs/heads/main',
        'sub/.git': 'gitdir: ../.git/modules/sub',
        'sub/file.txt': 'sub',
        'nested/.git/HEAD': 'nested',
        'nested/code.ts': 'code',
      },
      (project) => {
        chmodSync(join(project, '.git'), 0o000)
        chmodSync(join(project, 'sub/.git'), 0o000)
        chmodSync(join(project, 'nested/.git'), 0o000)
      },
    )
    expect(paths).toEqual(['nested', 'nested/code.ts', 'sub', 'sub/file.txt'])
    expect(entry.pruned).toBe(3)
  })
})

describe('.gitignore', () => {
  test('root and nested patterns exclude paths; .gitignore files themselves are included', async () => {
    const { paths } = await checkpointPaths({
      '.gitignore': '*.log\ntmp/\n',
      'app.log': 'x',
      'tmp/a': 'x',
      'src/tmp': 'a file, not a directory',
      'src/.gitignore': 'generated.ts\n/local-only\n',
      'src/generated.ts': 'x',
      'src/deep/generated.ts': 'x',
      'src/local-only': 'x',
      'src/deep/local-only': 'kept: anchored to src/',
      'src/index.ts': 'x',
    })
    expect(paths).toEqual(['.gitignore', 'src', 'src/.gitignore', 'src/deep', 'src/deep/local-only', 'src/index.ts', 'src/tmp'])
  })

  test('negation re-includes a file, but not one whose parent directory is excluded', async () => {
    const { paths } = await checkpointPaths({
      '.gitignore': '*.log\n!keep.log\nlogs/\n!logs/keep.log\n',
      'a.log': 'x',
      'keep.log': 'kept',
      'logs/keep.log': 'not re-included',
    })
    expect(paths).toEqual(['.gitignore', 'keep.log'])
  })

  test('a lower .gitignore overrides a higher one', async () => {
    const { paths } = await checkpointPaths({
      '.gitignore': '*.gen\n',
      'pkg/.gitignore': '!keep.gen\n',
      'pkg/keep.gen': 'kept',
      'pkg/drop.gen': 'dropped',
      'keep.gen': 'dropped at the root',
    })
    expect(paths).toEqual(['.gitignore', 'pkg', 'pkg/.gitignore', 'pkg/keep.gen'])
  })

  test('pattern grammar: anchoring, **, character classes, escapes and comments', () => {
    const file = parseGitignore('', ['# comment', '/root-only', 'a/**/z', '**/any', 'docs/**', 'f[0-9].txt', '\\#hash', 'trail\\ ', 'dir/'].join('\n'))
    const ignored = (path: string, dir = false) => isGitignored([file], path, dir)
    expect(ignored('root-only')).toBe(true)
    expect(ignored('x/root-only')).toBe(false)
    expect(ignored('a/z')).toBe(true)
    expect(ignored('a/b/c/z')).toBe(true)
    expect(ignored('x/y/any')).toBe(true)
    expect(ignored('docs')).toBe(false)
    expect(ignored('docs/x')).toBe(true)
    expect(ignored('f1.txt')).toBe(true)
    expect(ignored('fa.txt')).toBe(false)
    expect(ignored('#hash')).toBe(true)
    expect(ignored('# comment')).toBe(false)
    expect(ignored('trail ')).toBe(true)
    expect(ignored('dir', false)).toBe(false)
    expect(ignored('x/dir', true)).toBe(true)
  })
})

describe('.bangent/checkpoint.json', () => {
  test('exclude replaces the default list', async () => {
    const { paths, entry } = await checkpointPaths({
      '.bangent/checkpoint.json': JSON.stringify({ exclude: ['coverage'] }),
      'node_modules/m.js': 'm',
      'dist/d.js': 'd',
      'coverage/c.json': 'c',
    })
    expect(paths).toEqual(['.bangent', '.bangent/checkpoint.json', 'dist', 'dist/d.js', 'node_modules', 'node_modules/m.js'])
    expect(entry.policy).toMatchObject({ source: 'config', exclude: ['coverage'], respectGitignore: true, configSha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
  })

  test('a path entry matches exactly that path; a name entry matches at any depth', async () => {
    const { paths } = await checkpointPaths({
      '.bangent/checkpoint.json': JSON.stringify({ exclude: ['pkg/gen', 'tmp'] }),
      'pkg/gen/a': 'x',
      'other/pkg/gen/a': 'kept',
      'deep/tmp/x': 'x',
    })
    expect(paths).toEqual(['.bangent', '.bangent/checkpoint.json', 'deep', 'other', 'other/pkg', 'other/pkg/gen', 'other/pkg/gen/a', 'pkg'])
  })

  test('respectGitignore false includes ignored files', async () => {
    const { paths } = await checkpointPaths({
      '.bangent/checkpoint.json': JSON.stringify({ respectGitignore: false }),
      '.gitignore': '*.log\n',
      'a.log': 'x',
      'node_modules/m': 'still excluded by the default list',
    })
    expect(paths).toEqual(['.bangent', '.bangent/checkpoint.json', '.gitignore', 'a.log'])
  })

  test('no config can include .git', async () => {
    for (const config of [{ exclude: [], respectGitignore: false }, { exclude: ['.git', 'x/.git'] }]) {
      const { paths, entry } = await checkpointPaths({
        '.bangent/checkpoint.json': JSON.stringify(config),
        '.git/HEAD': 'ref',
        'nested/.git/HEAD': 'ref',
        'sub/.git': 'gitdir: x',
      })
      expect(paths.filter((p) => p.split('/').includes('.git'))).toEqual([])
      expect(entry.policy.exclude).not.toContain('.git')
    }
  })

  test.each([
    ['unknown key', { exclude: [], extra: true }, 'unknown key "extra"'],
    ['wrong type for exclude', { exclude: 'node_modules' }, 'must be an array'],
    ['wrong type for respectGitignore', { respectGitignore: 'yes' }, 'must be true or false'],
    ['glob entry', { exclude: ['*.log'] }, 'glob'],
    ['leading slash', { exclude: ['/dist'] }, 'leading /'],
    ['dot segment', { exclude: ['a/../b'] }, '".." segment'],
    ['empty entry', { exclude: [''] }, 'is empty'],
    ['not an object', [], 'must be a JSON object'],
  ])('%s fails with checkpoint_config_invalid and writes no checkpoint', async (_name, config, reason) => {
    const { project, data } = tempBase()
    write(project, { '.bangent/checkpoint.json': JSON.stringify(config), 'a.ts': 'a' })
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const error = await expectCode(ws.checkpoint(binding, 'manual'), 'checkpoint_config_invalid')
    expect(error.message).toContain(reason)
    expect(await ws.history('ws')).toEqual([])
    expect(storeEntries(data, 'ws')).toEqual([])
  })

  test('invalid JSON fails without falling back to the default list', async () => {
    const { project, data } = tempBase()
    write(project, { '.bangent/checkpoint.json': '{ "exclude": [', 'a.ts': 'a' })
    const ws = await open(data)
    await expectCode(ws.checkpoint(await ws.bind('ws', project, 's1'), 'manual'), 'checkpoint_config_invalid')
  })
})

describe('checkpoint boundary', () => {
  test('symlinks are stored as links and sockets are skipped and listed', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a' })
    symlinkSync('a.txt', join(project, 'link'))
    symlinkSync('/etc/hostname', join(project, 'outside'))
    mkdirSync(join(project, 'run'))
    const server = Bun.listen({ unix: join(project, 'run/sock'), socket: { data() {} } })
    try {
      const ws = await open(data)
      const entry = await ws.checkpoint(await ws.bind('ws', project, 's1'), 'manual')
      expect(manifestPaths(data, 'ws', entry.seq)).toEqual(['a.txt', 'link', 'outside', 'run'])
      expect(entry.skipped).toEqual([{ path: 'run/sock', kind: 'socket' }])
    } finally {
      server.stop(true)
    }
  })
})
