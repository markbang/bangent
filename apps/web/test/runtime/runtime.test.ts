import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunSpec } from '../../server/executor'
import type { RuntimeStart } from '../../server/runtime'
import { git, shellTreeHash, treeHash, write } from '../workspace/helpers'
import { cleanup, open, rejection, tempBase } from './helpers'

afterEach(cleanup)

const sh = (script: string, extra: Partial<Omit<RunSpec, 'projectRoot'>> = {}): RuntimeStart['spec'] => ({
  argv: ['sh', '-c', script],
  cwd: '',
  limits: { timeoutMs: 0 },
  ...extra,
})

const read = (project: string, path = 'a.txt') => readFileSync(join(project, path), 'utf8')

describe('one run', () => {
  test('a failing command in a git repository: pre and post checkpoints, then rewind before restores the file and leaves .git identical', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'committed\n' })
    git(project, 'init', '-q', '-b', 'main')
    git(project, 'add', '-A')
    git(project, 'commit', '-q', '-m', 'one')
    const gitBefore = { tree: treeHash(join(project, '.git')), shell: shellTreeHash(join(project, '.git')) }
    const contentBefore = read(project)

    const runtime = await open(data)
    const run = await runtime.start({ workspace: 'ws', projectRoot: project, spec: sh('printf "dirty\\n" > a.txt; echo failing >&2; exit 3') })
    expect(run.info().status).toBe('running')
    const exit = await run.exit
    const contentDirty = read(project)
    const info = runtime.get(run.id)!

    expect(exit).toEqual({ kind: 'exited', code: 3 })
    expect(contentDirty).toBe('dirty\n')
    expect(info).toMatchObject({
      workspace: 'ws',
      status: 'ended',
      preCheckpoint: 1,
      postCheckpoint: 2,
      postTrusted: true,
      exit: { kind: 'exited', code: 3 },
      stdout: { bytes: 0, truncated: false },
      stderr: { bytes: 8, truncated: false },
      rewindable: { before: true, after: true },
    })
    expect(info.executorRunId).toBe(runtime.executor.get(info.executorRunId!)!.id)
    const history = await runtime.workspace.history('ws')
    expect(history.map((h) => [h.seq, h.kind, h.reason])).toEqual([
      [1, 'checkpoint', 'before-approved-command'],
      [2, 'checkpoint', 'manual'],
    ])

    const entry = await runtime.rewind(run.id, 'before')
    const contentAfter = read(project)
    const gitAfter = { tree: treeHash(join(project, '.git')), shell: shellTreeHash(join(project, '.git')) }
    console.log('git-scenario:', JSON.stringify({ contentBefore, contentDirty, contentAfter, rewind: { seq: entry.seq, from: entry.from }, gitBefore, gitAfter }))
    expect(entry).toMatchObject({ kind: 'rewind', from: 1 })
    expect(contentAfter).toBe(contentBefore)
    expect(gitAfter).toEqual(gitBefore)
    expect(git(project, 'status', '--porcelain')).toBe('')

    await runtime.rewind(run.id, 'after')
    expect(read(project)).toBe('dirty\n')
  })

  test('an existing binding with the same holder is reused; a different holder gets workspace_busy before any checkpoint', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a' })
    const runtime = await open(data)
    await (await runtime.start({ workspace: 'ws', projectRoot: project, holder: 's1', spec: sh('true') })).exit
    await (await runtime.start({ workspace: 'ws', projectRoot: project, holder: 's1', spec: sh('true') })).exit
    const error = await rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 's2', spec: sh('true') }))
    expect(error.code).toBe('workspace_busy')
    expect((await runtime.workspace.history('ws')).length).toBe(4)
  })

  test('a start the executor refuses is aborted with its error; the pre checkpoint stays and the workspace is free again', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a' })
    const runtime = await open(data)
    const error = await rejection(runtime.start({ workspace: 'ws', projectRoot: project, spec: { argv: ['no-such-command-xyz'], cwd: '', limits: { timeoutMs: 0 } } }))
    expect(error.code).toBe('command_not_found')
    const run = await runtime.start({ workspace: 'ws', projectRoot: project, spec: sh('true') })
    await run.exit
    expect(run.info()).toMatchObject({ preCheckpoint: 2, postCheckpoint: 3 })
  })
})

describe('failure semantics', () => {
  test.each([
    ['non-zero exit', sh('printf x > a.txt; exit 7'), { kind: 'exited', code: 7 }, true],
    ['timeout', sh('printf x > a.txt; exec sleep 30', { limits: { timeoutMs: 200 } }), { kind: 'timeout', code: null, signal: 'SIGTERM' }, true],
    ['killed by a signal', sh('printf x > a.txt; kill -KILL $$'), { kind: 'signaled', signal: 'SIGKILL' }, false],
    ['CPU limit', sh('printf x > a.txt; while :; do :; done', { limits: { timeoutMs: 0, cpuSeconds: 1 } }), { kind: 'limit', limit: 'cpuSeconds', signal: 'SIGXCPU' }, false],
  ] as const)('%s still takes the post checkpoint', async (_name, spec, expectedExit, trusted) => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a' })
    const runtime = await open(data)
    const run = await runtime.start({ workspace: 'ws', projectRoot: project, spec })
    expect(await run.exit).toEqual(expectedExit as never)
    const info = run.info()
    expect(info).toMatchObject({ status: 'ended', preCheckpoint: 1, postCheckpoint: 2, postTrusted: trusted, rewindable: { before: true, after: trusted } })
    expect(info.postError !== undefined).toBe(!trusted)
    if (!trusted) {
      const error = await rejection(runtime.rewind(run.id, 'after'))
      expect(error.code).toBe('not_rewindable')
    }
    await runtime.rewind(run.id, 'before')
    expect(read(project)).toBe('a')
  })

  test('cancel resolves with the cancelled exit after the post checkpoint', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a' })
    const runtime = await open(data)
    const run = await runtime.start({ workspace: 'ws', projectRoot: project, spec: sh('printf x > a.txt; echo ready; exec sleep 30') })
    while (run.info().stdout.bytes === 0) await Bun.sleep(10)
    expect(await run.cancel()).toEqual({ kind: 'cancelled', code: null, signal: 'SIGTERM' })
    expect(run.info()).toMatchObject({ status: 'ended', postCheckpoint: 2, postTrusted: true, rewindable: { before: true, after: true } })
  })

  test('a failed post checkpoint keeps the exit, records the error and is not rewindable to after', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a', 'secret.txt': 's' })
    const runtime = await open(data)
    const run = await runtime.start({ workspace: 'ws', projectRoot: project, spec: sh('chmod 000 secret.txt; exit 0') })
    try {
      expect(await run.exit).toEqual({ kind: 'exited', code: 0 })
      const info = run.info()
      expect(info).toMatchObject({ status: 'ended', postCheckpoint: null, postTrusted: false, exit: { kind: 'exited', code: 0 }, rewindable: { before: true, after: false } })
      expect(info.postError).toStartWith('checkpoint_failed:')
      expect((await rejection(runtime.rewind(run.id, 'after'))).code).toBe('not_rewindable')
    } finally {
      chmodSync(join(project, 'secret.txt'), 0o600)
    }
  })
})

describe('concurrency', () => {
  test('a second run or a rewind in a busy workspace is rejected before any checkpoint; another workspace runs in parallel', async () => {
    const { project, base, data } = tempBase()
    const other = join(base, 'other')
    write(project, { 'a.txt': 'a' })
    write(other, { 'b.txt': 'b' })
    const runtime = await open(data)
    const done = await runtime.start({ workspace: 'ws', projectRoot: project, spec: sh('true') })
    await done.exit
    const first = await runtime.start({ workspace: 'ws', projectRoot: project, spec: sh('echo started; exec sleep 30') })

    const [second, rewindDone, rewindFirst, parallel] = await Promise.all([
      rejection(runtime.start({ workspace: 'ws', projectRoot: project, spec: sh('true') })),
      rejection(runtime.rewind(done.id, 'before')),
      rejection(runtime.rewind(first.id, 'before')),
      runtime.start({ workspace: 'other', projectRoot: other, spec: sh('echo started; exec sleep 30') }),
    ])
    for (const error of [second, rewindDone, rewindFirst]) expect(error.code).toBe('workspace_running')
    expect((await runtime.workspace.history('ws')).map((h) => h.seq)).toEqual([1, 2, 3])
    expect(parallel.info().status).toBe('running')
    expect(first.info().status).toBe('running')

    await Promise.all([first.cancel(), parallel.cancel()])
    expect(first.info().postCheckpoint).toBe(4)
    expect(parallel.info()).toMatchObject({ preCheckpoint: 1, postCheckpoint: 2 })
    await runtime.rewind(done.id, 'before')
  })
})

describe('observation', () => {
  test('status moves running → posting → ended; output counts come from the executor and survive a reopen', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a' })
    const seen: string[] = []
    let runtime: Awaited<ReturnType<typeof open>>
    let id = ''
    runtime = await open(data, {
      workspace: {
        onPoint(point, detail) {
          if (point === 'checkpoint:before-rename' && detail.seq === 2) seen.push(runtime.get(id)!.status)
        },
      },
    })
    const run = await runtime.start({ workspace: 'ws', projectRoot: project, spec: sh('head -c 100 /dev/zero; head -c 7 /dev/zero >&2', { outputLimitBytes: 64 }) })
    id = run.id
    seen.push(run.info().status)
    await run.exit
    seen.push(run.info().status)
    expect(seen).toEqual(['running', 'posting', 'ended'])
    const info = run.info()
    expect(info.stdout).toEqual({ bytes: 100, truncated: true })
    expect(info.stderr).toEqual({ bytes: 7, truncated: false })
    await runtime.close()

    const reopened = await open(data)
    expect(reopened.get(id)).toEqual(info)
    expect(reopened.get('missing')).toBeUndefined()
    expect((await rejection(reopened.rewind('missing', 'before'))).code).toBe('run_not_found')
  })
})
