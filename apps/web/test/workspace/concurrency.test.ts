import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type HookPoint, openWorkspace, WorkspaceError, type WorkspaceOptions } from '../../server/workspace'
import { childScript, cleanup, open, tempBase, write } from './helpers'

afterEach(cleanup)

function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  let reached!: () => void
  const wasReached = new Promise<void>((resolve) => {
    reached = resolve
  })
  return { open, opened, reached, wasReached }
}

async function codeOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(WorkspaceError)
  return error as WorkspaceError
}

describe('one writer', () => {
  test('a second session binding the same workspace is rejected with workspace_busy naming the holder', async () => {
    const { project, data } = tempBase()
    const ws = await open(data)
    const first = await ws.bind('ws', project, 'session-a')
    const error = await codeOf(ws.bind('ws', project, 'session-b'))
    expect(error.code).toBe('workspace_busy')
    expect(error.message).toContain('session-a')
    await first.release()
    await ws.bind('ws', project, 'session-b')
  })

  test('operations on one workspace are serialized: a rewind and a checkpoint wait for a running checkpoint', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'one', 'b.txt': 'b' })
    const events: string[] = []
    let hold: ReturnType<typeof gate> | undefined
    const ws = await open(data, {
      async onPoint(point: HookPoint, detail) {
        events.push(`${point}@${detail.seq}`)
        if (hold && point === 'checkpoint:file') {
          const g = hold
          hold = undefined
          g.reached()
          await g.opened
        }
      },
    })
    const binding = await ws.bind('ws', project, 's1')
    const target = await ws.checkpoint(binding, 'manual')
    write(project, { 'a.txt': 'two' })
    events.length = 0

    hold = gate()
    const held = hold
    const slow = ws.checkpoint(binding, 'manual')
    await held.wasReached
    const rewind = ws.rewind(binding, target.seq)
    const after = ws.checkpoint(binding, 'turn-end')
    await Bun.sleep(50)
    expect(events).toEqual(['checkpoint:file@2'])
    expect((await ws.history('ws')).length).toBe(1)
    held.open()
    const [a, r, c] = await Promise.all([slow, rewind, after])

    expect([a.seq, r.seq, c.seq]).toEqual([2, 4, 5])
    const order = events.map((e) => e.split('@')[1])
    expect(order).toEqual([...order].sort((x, y) => Number(x) - Number(y)))
    expect((await ws.history('ws')).map((e) => `${e.seq}:${e.kind}:${e.reason ?? ''}`)).toEqual([
      '1:checkpoint:manual',
      '2:checkpoint:manual',
      '3:checkpoint:before-rewind',
      '4:rewind:',
      '5:checkpoint:turn-end',
    ])
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('one')
  })

  test('a second runtime process on the same data directory fails with runtime_busy naming the pid', async () => {
    const { project, data } = tempBase()
    const proc = Bun.spawn(['bun', childScript, JSON.stringify({ data, project, op: 'hold', point: '' })], { stdout: 'pipe', stderr: 'inherit' })
    const reader = proc.stdout.getReader()
    const { value } = await reader.read()
    expect(new TextDecoder().decode(value)).toContain('ready')
    try {
      const error = await codeOf(openWorkspace({ dataDir: data }))
      expect(error.code).toBe('runtime_busy')
      expect(error.message).toContain(`pid ${proc.pid}`)
    } finally {
      proc.kill('SIGKILL')
      await proc.exited
    }
    const ws = await open(data)
    expect(await ws.history('ws')).toEqual([])
  })
})

describe('gc', () => {
  async function withCheckpoints(count: number, onPoint?: WorkspaceOptions['onPoint']) {
    const { project, data } = tempBase()
    const ws = await open(data, { onPoint })
    const binding = await ws.bind('ws', project, 's1')
    write(project, { 'shared.txt': 'unchanged in every checkpoint' })
    for (let i = 1; i <= count; i++) {
      write(project, { 'n.txt': `version ${i}` })
      await ws.checkpoint(binding, 'manual')
    }
    return { ws, binding, project, data, dir: (seq: number) => join(data, 'store/ws', String(seq)) }
  }

  test('keepPerWorkspace 3 keeps the newest three snapshots; history is kept; hardlinked files survive', async () => {
    const { ws, binding, dir } = await withCheckpoints(5)
    const report = await ws.gc({ keepPerWorkspace: 3 })
    expect(report.deleted).toEqual([
      { workspace: 'ws', seq: 2 },
      { workspace: 'ws', seq: 1 },
    ])
    expect(report.kept).toBe(3)
    expect([1, 2, 3, 4, 5].map((seq) => existsSync(dir(seq)))).toEqual([false, false, true, true, true])
    for (const seq of [3, 4, 5]) expect((await ws.verify('ws', seq)).ok).toBe(true)
    expect((await ws.history('ws')).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5])
    expect((await codeOf(ws.rewind(binding, 1))).code).toBe('checkpoint_not_found')
    expect((await ws.gc({ keepPerWorkspace: 3 })).deleted).toEqual([])
  })

  test.each([
    ['verify', 'verify:pinned'],
    ['restore', 'restore:pinned'],
    ['rewind', 'rewind:staged'],
    ['checkpoint', 'checkpoint:file'],
  ] as const)('never deletes a snapshot a running %s uses', async (op, point) => {
    let hold: ReturnType<typeof gate> | undefined
    const { ws, binding, dir } = await withCheckpoints(4, async (p) => {
      if (hold && p === point) {
        const g = hold
        hold = undefined
        g.reached()
        await g.opened
      }
    })
    hold = gate()
    const held = hold
    const running =
      op === 'verify'
        ? ws.verify('ws', 1)
        : op === 'restore'
          ? ws.restore(binding, 1, ['n.txt'])
          : op === 'rewind'
            ? ws.rewind(binding, 1)
            : ws.checkpoint(binding, 'manual')
    await held.wasReached
    const inUse = op === 'checkpoint' ? 4 : 1
    const report = await ws.gc({ keepPerWorkspace: 0 })
    expect(report.inUse).toContainEqual({ workspace: 'ws', seq: inUse })
    expect(report.deleted).not.toContainEqual({ workspace: 'ws', seq: inUse })
    expect(existsSync(dir(inUse))).toBe(true)
    held.open()
    const result = await running
    expect((await ws.verify('ws', inUse)).ok).toBe(true)
    if (op === 'checkpoint') expect((await ws.verify('ws', (result as { seq: number }).seq)).ok).toBe(true)
    await ws.gc({ keepPerWorkspace: 0 })
    expect(existsSync(dir(inUse))).toBe(false)
  })
})
