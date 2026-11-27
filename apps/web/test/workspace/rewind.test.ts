import { afterEach, describe, expect, test } from 'bun:test'
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WorkspaceError } from '../../server/workspace'
import { cleanup, fileInodes, git, largeFile, manifestEntries, open, shellTreeHash, snapshotTree, storeEntries, tempBase, treeHash, write } from './helpers'

afterEach(cleanup)

async function expectCode(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(WorkspaceError)
  expect((error as WorkspaceError).code).toBe(code as WorkspaceError['code'])
  return error as WorkspaceError
}

const isIncluded = (path: string) => !path.split('/').some((p) => p === '.git' || p === 'node_modules' || p === '.cache' || p.endsWith('.log'))

describe('rewind', () => {
  test('restores files, directories, modes, mtimes and symlinks; appends history and keeps newer entries', async () => {
    const { project, data, base } = tempBase()
    write(project, { 'a.txt': 'one', 'src/b.ts': 'b', 'bin/run.sh': '#!/bin/sh' })
    chmodSync(join(project, 'bin/run.sh'), 0o755)
    utimesSync(join(project, 'a.txt'), 1_700_000_000, 1_700_000_000)
    symlinkSync('../a.txt', join(project, 'src/link'))
    symlinkSync(join(base, 'outside-target'), join(project, 'outside'))
    writeFileSync(join(base, 'outside-target'), 'untouched')
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const first = await ws.checkpoint(binding, 'manual')
    const expected = snapshotTree(project)

    write(project, { 'a.txt': 'two', 'new.txt': 'new', 'src/c.ts': 'c' })
    chmodSync(join(project, 'bin/run.sh'), 0o600)
    const second = await ws.checkpoint(binding, 'turn-end')

    const rewind = await ws.rewind(binding, first.seq)
    expect(snapshotTree(project)).toEqual(expected)
    expect(statSync(join(project, 'bin/run.sh')).mode & 0o777).toBe(0o755)
    expect(Math.round(statSync(join(project, 'a.txt')).mtimeMs / 1000)).toBe(1_700_000_000)
    expect(lstatSync(join(project, 'outside')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(base, 'outside-target'), 'utf8')).toBe('untouched')

    const history = await ws.history('ws')
    expect(history.map((e) => [e.seq, e.kind, e.reason ?? null, e.from ?? null])).toEqual([
      [1, 'checkpoint', 'manual', null],
      [2, 'checkpoint', 'turn-end', null],
      [3, 'checkpoint', 'before-rewind', null],
      [4, 'rewind', null, 1],
    ])
    expect(rewind).toMatchObject({ kind: 'rewind', from: 1, tier: 'copy', notMaterialised: 0 })
    expect(readdirSync(base).sort()).toEqual(['data', 'outside-target', 'project'])

    await ws.rewind(binding, second.seq)
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('two')
    expect(existsSync(join(project, 'new.txt'))).toBe(true)
  })

  test('every .git stays byte-identical, excluded paths keep their inodes, and no git command runs', async () => {
    const { project, data, base } = tempBase()
    write(project, { 'README.md': 'v1', '.gitignore': '*.log\n', 'nested/lib.ts': 'lib' })
    git(project, 'init', '-q', '-b', 'main')
    git(project, 'add', '-A')
    git(project, 'commit', '-q', '-m', 'one')
    git(join(project, 'nested'), 'init', '-q', '-b', 'main')
    write(project, { 'node_modules/dep/index.js': 'dep', '.cache/c': 'cache', 'debug.log': 'log', 'sub/.git': 'gitdir: elsewhere' })

    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    write(project, { 'README.md': 'v2', 'added.ts': 'added' })
    git(project, 'add', '-A')
    git(project, 'commit', '-q', '-m', 'two')
    write(project, { 'debug.log': 'log after' })
    const logBefore = git(project, 'log', '--format=%H')

    const gitDirs = ['.git', 'nested/.git']
    const before = gitDirs.map((d) => [treeHash(join(project, d)), shellTreeHash(join(project, d))])
    const subGit = readFileSync(join(project, 'sub/.git'))
    const carriedIds = ['node_modules', '.cache', 'debug.log', '.git', 'nested/.git', 'sub/.git'].map((p) => lstatSync(join(project, p)).ino)

    const shimDir = join(base, 'shim')
    mkdirSync(shimDir)
    writeFileSync(join(shimDir, 'git'), `#!/bin/sh\necho ran >> "${join(base, 'git-ran')}"\nexit 1\n`, { mode: 0o755 })
    const path = process.env.PATH
    process.env.PATH = `${shimDir}:${path}`
    try {
      await ws.rewind(binding, target.seq)
    } finally {
      process.env.PATH = path
    }
    expect(existsSync(join(base, 'git-ran'))).toBe(false)

    expect(gitDirs.map((d) => [treeHash(join(project, d)), shellTreeHash(join(project, d))])).toEqual(before)
    expect(readFileSync(join(project, 'sub/.git'))).toEqual(subGit)
    expect(['node_modules', '.cache', 'debug.log', '.git', 'nested/.git', 'sub/.git'].map((p) => lstatSync(join(project, p)).ino)).toEqual(carriedIds)
    expect(readFileSync(join(project, 'debug.log'), 'utf8')).toBe('log after')
    expect(readFileSync(join(project, 'README.md'), 'utf8')).toBe('v1')
    expect(existsSync(join(project, 'added.ts'))).toBe(false)

    expect(git(project, 'log', '--format=%H')).toBe(logBefore)
    expect(git(project, 'status', '--porcelain')).toContain('README.md')
  })

  test('a checkpoint taken under an older policy does not materialise newly included paths', async () => {
    const { project, data } = tempBase()
    write(project, { 'src/a.ts': 'a', 'dist/out.js': 'old build' })
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    write(project, { '.bangent/checkpoint.json': JSON.stringify({ exclude: ['node_modules'] }), 'dist/out.js': 'live build' })
    await ws.checkpoint(binding, 'manual')
    const entry = await ws.rewind(binding, target.seq)
    expect(readFileSync(join(project, 'dist/out.js'), 'utf8')).toBe('live build')
    expect(existsSync(join(project, '.bangent'))).toBe(false)
    expect(entry.policy.source).toBe('config')
  })

  test('entries of the target that the current policy excludes are counted and the live version is carried', async () => {
    const { project, data } = tempBase()
    write(project, { '.bangent/checkpoint.json': JSON.stringify({ exclude: [] }), 'dist/out.js': 'checkpointed build', 'a.ts': 'a' })
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    write(project, { '.bangent/checkpoint.json': JSON.stringify({ exclude: ['dist'] }), 'dist/out.js': 'live build' })
    const entry = await ws.rewind(binding, target.seq)
    expect(entry.notMaterialised).toBe(2)
    expect(readFileSync(join(project, 'dist/out.js'), 'utf8')).toBe('live build')
  })

  test('carry_conflict: a file in the target where a carried path needs a directory leaves the project unchanged', async () => {
    const { project, data, base } = tempBase()
    write(project, { pkg: 'a file named pkg' })
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    write(project, {})
    Bun.spawnSync(['rm', project + '/pkg'])
    write(project, { 'pkg/node_modules/x.js': 'x', 'pkg/index.ts': 'i' })
    git(join(project, 'pkg'), 'init', '-q')
    const before = treeHash(project)
    await expectCode(ws.rewind(binding, target.seq), 'carry_conflict')
    expect(treeHash(project)).toBe(before)
    expect(readdirSync(base).sort()).toEqual(['data', 'project'])
  })

  test('parent_not_writable stops the rewind before anything happens', async () => {
    const { project, data, base } = tempBase()
    const inner = join(project, 'inner')
    write(inner, { 'a.ts': 'a' })
    const ws = await open(data)
    const binding = await ws.bind('ws', inner, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    chmodSync(project, 0o500)
    try {
      expect((await ws.probe(inner)).parentWritable).toBe(false)
      await expectCode(ws.rewind(binding, target.seq), 'parent_not_writable')
    } finally {
      chmodSync(project, 0o700)
    }
    expect((await ws.history('ws')).length).toBe(1)
    void base
  })
})

describe('verify, restore and snapshot safety', () => {
  test('an in-place append to a workspace file leaves every snapshot unchanged; no store file shares an inode with the project', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'one\n', 'b.txt': 'same' })
    writeFileSync(join(project, 'big.bin'), largeFile('x'))
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const first = await ws.checkpoint(binding, 'manual')
    const second = await ws.checkpoint(binding, 'manual')
    expect(second.bytesCopied).toBe(0)

    const store = join(data, 'store/ws')
    const bigIn = (seq: number) => statSync(join(store, String(seq), 'tree/big.bin'))
    expect(bigIn(second.seq).ino).toBe(bigIn(first.seq).ino)
    const projectInodes = fileInodes(project)
    const storeInodes = fileInodes(store)
    expect([...storeInodes.keys()].filter((id) => projectInodes.has(id))).toEqual([])
    for (const path of storeInodes.values()) expect(statSync(join(store, path)).mode & 0o222).toBe(0)

    appendFileSync(join(project, 'a.txt'), 'two\n')
    appendFileSync(join(project, 'big.bin'), 'two\n')
    expect((await ws.verify('ws', first.seq)).ok).toBe(true)
    expect((await ws.verify('ws', second.seq)).ok).toBe(true)
    await ws.rewind(binding, second.seq)
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('one\n')
    expect(readFileSync(join(project, 'big.bin'))).toEqual(largeFile('x'))
  })

  test('a changed pack byte or a missing stored file is reported by verify and makes rewind and restore fail with checkpoint_corrupt', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'one', 'b.txt': 'b' })
    writeFileSync(join(project, 'big.bin'), largeFile('x'))
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    write(project, { 'a.txt': 'two' })
    const a = manifestEntries(data, 'ws', target.seq).find((e) => e.path === 'a.txt')!
    const packFile = join(data, 'store/ws/packs', String(a.blob!.pack))
    chmodSync(packFile, 0o644)
    const bytes = readFileSync(packFile)
    bytes[a.blob!.offset] = 'X'.charCodeAt(0)
    writeFileSync(packFile, bytes)
    Bun.spawnSync(['rm', '-f', join(data, 'store/ws', String(target.seq), 'tree/big.bin')])
    expect(await ws.verify('ws', target.seq)).toEqual({ seq: target.seq, ok: false, mismatched: ['a.txt'], missing: ['big.bin'] })
    const before = treeHash(project)
    await expectCode(ws.rewind(binding, target.seq), 'checkpoint_corrupt')
    await expectCode(ws.restore(binding, target.seq, ['b.txt']), 'checkpoint_corrupt')
    expect(treeHash(project)).toBe(before)
    expect((await ws.history('ws')).length).toBe(1)

    Bun.spawnSync(['rm', '-f', packFile])
    expect(await ws.verify('ws', target.seq)).toMatchObject({ ok: false, missing: ['a.txt', 'b.txt', 'big.bin'] })
  })

  test('restore replaces listed paths, removes paths absent from the checkpoint, and refuses excluded or outside paths', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'one', 'src/b.ts': 'b', 'c.txt': 'c' })
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    write(project, { 'a.txt': 'two', 'src/b.ts': 'b2', 'c.txt': 'c2', 'new.txt': 'new' })
    const entry = await ws.restore(binding, target.seq, ['a.txt', 'new.txt'])
    expect(entry).toMatchObject({ kind: 'restore', from: target.seq, files: 1 })
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('one')
    expect(existsSync(join(project, 'new.txt'))).toBe(false)
    expect(readFileSync(join(project, 'c.txt'), 'utf8')).toBe('c2')
    await expectCode(ws.restore(binding, target.seq, ['../etc/passwd']), 'path_outside_project')
    await expectCode(ws.restore(binding, target.seq, ['/etc/passwd']), 'path_outside_project')
    await expectCode(ws.restore(binding, target.seq, ['.git/HEAD']), 'path_excluded')
    await expectCode(ws.restore(binding, target.seq, ['node_modules/x']), 'path_excluded')
    await expectCode(ws.restore(binding, target.seq, ['src']), 'path_not_restorable')
    expect(readdirSync(project).sort()).toEqual(['a.txt', 'c.txt', 'src'])
  })

  test('a file edited between the two stat passes causes retries, then workspace_unstable and no checkpoint', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a', 'b.txt': 'b' })
    let edits = 0
    const ws = await open(data, {
      onPoint(point) {
        if (point === 'checkpoint:before-rename') return
        if (point === 'checkpoint:file') {
          edits++
          appendFileSync(join(project, 'b.txt'), 'x')
        }
      },
    })
    const binding = await ws.bind('ws', project, 's1')
    await expectCode(ws.checkpoint(binding, 'manual'), 'workspace_unstable')
    expect(edits).toBe(6)
    expect(await ws.history('ws')).toEqual([])
    expect(storeEntries(data, 'ws')).toEqual([])
  })

  test('commands_running refuses checkpoint, restore and rewind', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a' })
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    binding.setCommandsRunning(true)
    await expectCode(ws.checkpoint(binding, 'manual'), 'commands_running')
    await expectCode(ws.restore(binding, target.seq, ['a.txt']), 'commands_running')
    await expectCode(ws.rewind(binding, target.seq), 'commands_running')
    binding.setCommandsRunning(false)
    await ws.checkpoint(binding, 'manual')
  })
})

describe('durability', () => {
  test('history, snapshots and bindings survive a restart; forget deletes history but not the project', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'one' })
    let ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    write(project, { 'a.txt': 'two' })
    ws.close()

    ws = await open(data)
    expect((await ws.history('ws')).map((e) => e.seq)).toEqual([target.seq])
    await expectCode(ws.bind('ws', project, 's2'), 'workspace_busy')
    const again = await ws.bind('ws', project, 's1')
    await ws.rewind(again, target.seq)
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('one')

    await expectCode(ws.forget('ws'), 'workspace_bound')
    await again.release()
    await ws.forget('ws')
    expect(await ws.history('ws')).toEqual([])
    expect(existsSync(join(data, 'store/ws'))).toBe(false)
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('one')
  })

  test('bind validates the id, the root and the data directory', async () => {
    const { project, data, base } = tempBase()
    const ws = await open(data)
    await expectCode(ws.bind('Bad_ID', project, 's1'), 'invalid_workspace_id')
    await expectCode(ws.bind('ws', join(base, 'missing'), 's1'), 'not_a_directory')
    write(base, { file: 'x' })
    await expectCode(ws.bind('ws', join(base, 'file'), 's1'), 'not_a_directory')
    await expectCode(ws.bind('ws', data, 's1'), 'root_inside_data')
    await expectCode(ws.bind('ws', base, 's1'), 'root_contains_data')
    const binding = await ws.bind('ws', project, 's1')
    await binding.release()
    mkdirSync(join(base, 'other'))
    await expectCode(ws.bind('ws', join(base, 'other'), 's1'), 'root_changed')
  })
})
