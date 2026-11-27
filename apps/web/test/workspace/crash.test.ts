import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, lstatSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { type HookPoint, WorkspaceError } from '../../server/workspace'
import { cleanup, git, open, runChildUntilKilled, shellTreeHash, snapshotTree, storeEntries, tempBase, treeHash, write } from './helpers'

afterEach(cleanup)

const carried = ['.git', 'node_modules', 'debug.log', 'pkg/.git', 'pkg/node_modules']
const isCarried = (path: string) => carried.some((c) => path === c || path.startsWith(`${c}/`))

/** A git project with excluded paths, one target checkpoint, then edits; the workspace is closed again. */
async function rewindFixture() {
  const { project, data, base } = tempBase()
  write(project, { 'a.txt': 'target', 'src/keep.ts': 'keep', '.gitignore': '*.log\n', 'pkg/index.ts': 'pkg' })
  git(project, 'init', '-q', '-b', 'main')
  git(project, 'add', '-A')
  git(project, 'commit', '-q', '-m', 'one')
  git(join(project, 'pkg'), 'init', '-q')
  write(project, { 'node_modules/dep/index.js': 'dep', 'pkg/node_modules/x.js': 'x', 'debug.log': 'log' })
  const ws = await open(data)
  const target = await ws.checkpoint(await ws.bind('ws', project, 's1'), 'manual')
  const targetTree = snapshotTree(project, isCarried)
  write(project, { 'a.txt': 'edited', 'src/new.ts': 'new', 'debug.log': 'log edited' })
  ws.close()
  const beforeTree = snapshotTree(project, isCarried)
  const carriedState = () => carried.map((p) => [p, lstatSync(join(project, p)).ino, treeHashOrFile(join(project, p))])
  return { project, data, base, target, targetTree, beforeTree, carriedBefore: carriedState(), carriedState }
}

function treeHashOrFile(path: string): string {
  return lstatSync(path).isDirectory() ? treeHash(path) : Bun.hash(Bun.file(path).size.toString()).toString()
}

async function expectCode(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(WorkspaceError)
  expect((error as WorkspaceError).code).toBe(code as WorkspaceError['code'])
}

describe('killing the process during a checkpoint', () => {
  test.each([
    ['while copying files', 'checkpoint:file', 3],
    ['after the snapshot is renamed, before the history row', 'checkpoint:before-commit', undefined],
  ])('%s leaves no history row and no adoptable snapshot', async (_name, point, index) => {
    const { project, data } = tempBase()
    const files: Record<string, string> = {}
    for (let i = 0; i < 20; i++) files[`f${i}.txt`] = `file ${i}`
    write(project, files)
    const child = await runChildUntilKilled({ data, project, op: 'checkpoint', point, index })
    expect(child.signal).toBe('SIGKILL')
    expect(storeEntries(data, 'ws')).toEqual([point === 'checkpoint:file' ? '1.tmp' : '1', 'packs/1'])

    const ws = await open(data)
    expect(await ws.history('ws')).toEqual([])
    expect(storeEntries(data, 'ws')).toEqual([])
    const removed = [...ws.startup.removedTemp, ...ws.startup.removedOrphans].map((path) => relative(join(data, 'store/ws'), path)).sort()
    expect(removed).toEqual([point === 'checkpoint:file' ? '1.tmp' : '1', 'packs/1'])

    write(project, { 'f0.txt': 'changed after the crash' })
    const entry = await ws.checkpoint(await ws.bind('ws', project, 's1'), 'manual')
    expect(entry.seq).toBe(1)
    expect(await ws.verify('ws', 1)).toMatchObject({ ok: true })
  })

  test('a real failure (an unreadable file) and an injected failure both fail cleanly with no temp state', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a', 'secret.txt': 's' })
    let inject = false
    const ws = await open(data, {
      onPoint(point) {
        if (inject && point === 'checkpoint:file') throw new Error('injected')
      },
    })
    const binding = await ws.bind('ws', project, 's1')
    chmodSync(join(project, 'secret.txt'), 0o000)
    await expectCode(ws.checkpoint(binding, 'manual'), 'checkpoint_failed')
    chmodSync(join(project, 'secret.txt'), 0o600)
    inject = true
    await expectCode(ws.checkpoint(binding, 'manual'), 'checkpoint_failed')
    expect(await ws.history('ws')).toEqual([])
    expect(storeEntries(data, 'ws')).toEqual([])
  })
})

describe('killing the process during a rewind', () => {
  const cases: [HookPoint, number | undefined, 'auto' | 'two-step', 'before' | 'target'][] = [
    ['rewind:materialising', undefined, 'auto', 'before'],
    ['rewind:staged', undefined, 'auto', 'before'],
    ['rewind:carrying', 1, 'auto', 'before'],
    ['rewind:carrying', 3, 'auto', 'before'],
    ['rewind:carried', undefined, 'auto', 'before'],
    ['rewind:carried', undefined, 'two-step', 'before'],
    ['rewind:moved-old', undefined, 'two-step', 'target'],
    ['rewind:switched', undefined, 'auto', 'target'],
    ['rewind:moved-back', 2, 'auto', 'target'],
    ['rewind:moved-back', 2, 'two-step', 'target'],
    ['rewind:before-commit', undefined, 'auto', 'target'],
    ['rewind:before-commit', undefined, 'two-step', 'target'],
    ['rewind:rolling-back', 1, 'auto', 'before'],
    ['rewind:rolling-back', 1, 'two-step', 'before'],
    ['rewind:rolling-back', 2, 'auto', 'before'],
    ['rewind:rolling-back', 2, 'two-step', 'before'],
  ]

  test.each(cases)('at %s #%s (%s) the restarted runtime yields a whole tree (%s) and never loses a .git', async (point, index, switchMode, expected) => {
    const f = await rewindFixture()
    const fail = point === 'rewind:rolling-back' ? (index === 2 ? 'rewind:moved-back' : 'rewind:switched') : undefined
    const child = await runChildUntilKilled({ data: f.data, project: f.project, op: 'rewind', seq: f.target.seq, point, index: fail ? undefined : index, fail, switchMode })
    expect(child.signal).toBe('SIGKILL')

    const ws = await open(f.data, { switchMode })
    expect(ws.startup.intents).toEqual([{ workspace: 'ws', outcome: expected === 'before' ? 'rolled-back' : 'rolled-forward' }])
    expect(snapshotTree(f.project, isCarried)).toEqual(expected === 'before' ? f.beforeTree : f.targetTree)
    expect(f.carriedState()).toEqual(f.carriedBefore)
    expect(readdirSync(f.base).sort()).toEqual(['data', 'project'])
    const kinds = (await ws.history('ws')).map((e) => e.kind)
    expect(kinds).toEqual(expected === 'before' ? ['checkpoint'] : ['checkpoint', 'checkpoint', 'rewind'])
    expect(storeEntries(f.data, 'ws')).toEqual(expected === 'before' ? ['1', 'packs/1'] : ['1', '2', 'packs/1', 'packs/2'])

    const binding = await ws.bind('ws', f.project, 's1')
    await ws.rewind(binding, f.target.seq)
    expect(snapshotTree(f.project, isCarried)).toEqual(f.targetTree)
  })
})

describe('failures during a live rewind', () => {
  type Mode = 'auto' | 'two-step'
  const points: [HookPoint, number | undefined, string, Mode[]][] = [
    ['checkpoint:file', 1, 'checkpoint_failed', ['auto', 'two-step']],
    ['checkpoint:before-rename', undefined, 'checkpoint_failed', ['auto', 'two-step']],
    ['checkpoint:before-commit', undefined, 'checkpoint_failed', ['auto', 'two-step']],
    ['rewind:materialising', undefined, 'checkpoint_failed', ['auto', 'two-step']],
    ['rewind:staged', undefined, 'carry_failed', ['auto', 'two-step']],
    ['rewind:carrying', 1, 'carry_failed', ['auto', 'two-step']],
    ['rewind:carrying', 5, 'carry_failed', ['auto', 'two-step']],
    ['rewind:carried', undefined, 'switch_failed', ['auto', 'two-step']],
    ['rewind:moved-old', undefined, 'switch_failed', ['two-step']],
    ['rewind:switched', undefined, 'rewind_failed', ['auto', 'two-step']],
    ['rewind:moved-back', 1, 'rewind_failed', ['auto', 'two-step']],
    ['rewind:moved-back', 5, 'rewind_failed', ['auto', 'two-step']],
    ['rewind:before-commit', undefined, 'rewind_failed', ['auto', 'two-step']],
  ]
  const cases = points.flatMap(([point, index, code, modes]) => modes.map((mode) => [point, index ?? '-', mode, code] as const))

  test.each(cases)('a failure at %s #%s (%s) rejects with %s and leaves the project exactly as before', async (point, index, mode, code) => {
    const f = await rewindFixture()
    let armed = true
    let hit = false
    const ws = await open(f.data, {
      switchMode: mode,
      onPoint(p, detail) {
        if (armed && p === point && (index === '-' || detail.index === index)) {
          hit = true
          throw new Error('injected')
        }
      },
    })
    expect(ws.switchMode).toBe(mode === 'auto' ? 'exchange' : 'two-step')
    const binding = await ws.bind('ws', f.project, 's1')
    const historyBefore = await ws.history('ws')
    const hashBefore = [treeHash(f.project), shellTreeHash(f.project)]
    const gitBefore = ['.git', 'pkg/.git'].map((d) => shellTreeHash(join(f.project, d)))

    await expectCode(ws.rewind(binding, f.target.seq), code)
    expect(hit).toBe(true)

    expect([treeHash(f.project), shellTreeHash(f.project)]).toEqual(hashBefore)
    expect(['.git', 'pkg/.git'].map((d) => shellTreeHash(join(f.project, d)))).toEqual(gitBefore)
    expect(f.carriedState()).toEqual(f.carriedBefore)
    expect(await ws.history('ws')).toEqual(historyBefore)
    expect(readdirSync(f.base).sort()).toEqual(['data', 'project'])
    expect(storeEntries(f.data, 'ws')).toEqual([String(f.target.seq), `packs/${f.target.seq}`])
    expect(ws.store.intents()).toEqual([])

    armed = false
    const entry = await ws.rewind(binding, f.target.seq)
    expect(entry.kind).toBe('rewind')
    expect(snapshotTree(f.project, isCarried)).toEqual(f.targetTree)
    expect(f.carriedState()).toEqual(f.carriedBefore)
    expect((await ws.history('ws')).map((e) => `${e.kind}:${e.reason ?? e.from}`)).toEqual(['checkpoint:manual', 'checkpoint:before-rewind', 'rewind:1'])
    expect(readdirSync(f.base).sort()).toEqual(['data', 'project'])
  })

  test('a real carry failure (a read-only parent) moves back what was already carried', async () => {
    const f = await rewindFixture()
    const ws = await open(f.data)
    chmodSync(join(f.project, 'pkg'), 0o555)
    try {
      const fullBefore = treeHash(f.project)
      await expectCode(ws.rewind(await ws.bind('ws', f.project, 's1'), f.target.seq), 'carry_failed')
      expect(treeHash(f.project)).toBe(fullBefore)
      expect(readdirSync(f.base).sort()).toEqual(['data', 'project'])
    } finally {
      chmodSync(join(f.project, 'pkg'), 0o755)
    }
    expect(f.carriedState()).toEqual(f.carriedBefore)
  })
})
