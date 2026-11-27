import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { write } from '../workspace/helpers'
import { cleanup, open, rejection, startChild, tempBase } from './helpers'

afterEach(cleanup)

const read = (project: string) => readFileSync(join(project, 'a.txt'), 'utf8')

function groupAlive(pgid: number): boolean {
  return Bun.spawnSync(['pgrep', '-g', String(pgid)]).exitCode === 0
}

describe('SIGKILL of the runtime', () => {
  test('during a run: the reopen marks it interrupted, takes no post and rewinds the project to the pre checkpoint before returning', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'original' })
    const { proc, report } = await startChild({ data, project, mode: 'run' })
    expect(report).not.toBeNull()
    expect(read(project)).toBe('half-written')
    expect(report!.info).toMatchObject({ status: 'running', preCheckpoint: 1, postCheckpoint: null })
    proc.kill('SIGKILL')
    await proc.exited
    for (let i = 0; i < 100 && groupAlive(report!.pid); i++) await Bun.sleep(20)
    const beforeReopen = read(project)

    const runtime = await open(data)
    const info = runtime.get(report!.id)!
    const history = await runtime.workspace.history('ws')
    console.log(
      'sigkill-recovery:',
      JSON.stringify({ signal: proc.signalCode, beforeReopen, afterReopen: read(project), recovered: runtime.recovered, info, history: history.map((h) => [h.seq, h.kind, h.reason ?? h.from]) }),
    )
    expect(proc.signalCode).toBe('SIGKILL')
    expect(groupAlive(report!.pid)).toBe(false)
    expect(read(project)).toBe('original')
    expect(info).toMatchObject({
      status: 'interrupted',
      executorRunId: report!.executorRunId,
      exit: { kind: 'interrupted' },
      preCheckpoint: 1,
      postCheckpoint: null,
      postTrusted: false,
      rewindable: { before: true, after: false },
      recovery: { reason: 'the runtime stopped while the command was running', rewoundTo: 1, rewindSeq: 3 },
    })
    expect(info.exit).toEqual(runtime.executor.get(report!.executorRunId)!.exit)
    expect(history.map((h) => [h.seq, h.kind])).toEqual([
      [1, 'checkpoint'],
      [2, 'checkpoint'],
      [3, 'rewind'],
    ])
    expect(history[1]!.reason).toBe('before-rewind')
    expect((await rejection(runtime.rewind(report!.id, 'after'))).code).toBe('not_rewindable')

    await runtime.close()
    const again = await open(data)
    expect(again.recovered).toEqual([])
    expect(again.get(report!.id)).toEqual(info)
  })

  test('during the post checkpoint: the reopen keeps the finished command result and its exit, without a post', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'original' })
    const { proc, report } = await startChild({ data, project, mode: 'post' })
    expect(report).toBeNull()
    await proc.exited
    expect(proc.signalCode).toBe('SIGKILL')

    const runtime = await open(data)
    expect(runtime.recovered).toMatchObject([{ status: 'ended', rewoundTo: null }])
    const info = runtime.get(runtime.recovered[0]!.id)!
    expect(read(project)).toBe('finished')
    expect(info).toMatchObject({
      status: 'ended',
      exit: { kind: 'exited', code: 4 },
      preCheckpoint: 1,
      postCheckpoint: null,
      postTrusted: false,
      postError: 'the runtime stopped during the post checkpoint',
      rewindable: { before: true, after: false },
    })
    await runtime.rewind(info.id, 'before')
    expect(read(project)).toBe('original')
  })

  test('a recovery that cannot rewind fails openRuntime with recovery_failed and retries on the next open', async () => {
    const { project, data, base } = tempBase()
    write(project, { 'a.txt': 'original' })
    const { proc, report } = await startChild({ data, project, mode: 'run' })
    proc.kill('SIGKILL')
    await proc.exited
    for (let i = 0; i < 100 && groupAlive(report!.pid); i++) await Bun.sleep(20)

    chmodSync(base, 0o500)
    const error = await rejection(open(data))
    chmodSync(base, 0o700)
    expect(error.code).toBe('recovery_failed')
    expect(error.message).toContain('parent_not_writable')
    expect(read(project)).toBe('half-written')

    const runtime = await open(data)
    expect(read(project)).toBe('original')
    expect(runtime.get(report!.id)).toMatchObject({ status: 'interrupted', postCheckpoint: null })
  })
})
