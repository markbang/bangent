import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup as cleanupRuntime, open as openRuntime, rejection, tempBase as runtimeBase } from '../runtime/helpers'
import { cleanup, open, tempBase, write } from './helpers'

afterEach(async () => {
  cleanup()
  await cleanupRuntime()
})

const rows = (data: string) =>
  new Database(join(data, 'workspace.sqlite'), { readonly: true }).query<{ workspace: string; user_id: string | null }, []>('SELECT workspace, user_id FROM workspaces ORDER BY workspace').all()

const version = (data: string) => new Database(join(data, 'workspace.sqlite'), { readonly: true }).query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version

/** Turns a current workspace database back into schema version 1: no `user_id`, as written before accounts. */
function downgradeToVersion1(data: string): void {
  const db = new Database(join(data, 'workspace.sqlite'))
  db.run('DROP INDEX workspaces_user')
  db.run('ALTER TABLE workspaces DROP COLUMN user_id')
  db.run('PRAGMA user_version = 1')
  db.close()
}

describe('workspace owner', () => {
  test('a bind without an owner leaves user_id NULL; a bind with one records it', async () => {
    const { base, project, data } = tempBase()
    const other = join(base, 'other')
    mkdirSync(other)
    const ws = await open(data)
    await (await ws.bind('anon', project, 's1')).release()
    await (await ws.bind('owned', other, 's1', 'user-a')).release()
    expect(rows(data)).toEqual([
      { workspace: 'anon', user_id: null },
      { workspace: 'owned', user_id: 'user-a' },
    ])
    expect(version(data)).toBe(2)
  })

  test('a version-1 database migrates; its legacy row is filled by the first bind that names an owner and keeps its checkpoints', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'before accounts' })
    const first = await open(data)
    const binding = await first.bind('legacy', project, 's1')
    const checkpoint = await first.checkpoint(binding, 'manual')
    await binding.release()
    first.close()
    downgradeToVersion1(data)
    expect(version(data)).toBe(1)

    const ws = await open(data)
    expect(version(data)).toBe(2)
    expect(rows(data)).toEqual([{ workspace: 'legacy', user_id: null }])
    const owned = await ws.bind('legacy', project, 's1', 'user-a')
    expect(rows(data)).toEqual([{ workspace: 'legacy', user_id: 'user-a' }])
    expect((await ws.history('legacy')).map((entry) => entry.seq)).toEqual([checkpoint.seq])
    write(project, { 'a.txt': 'changed' })
    await ws.rewind(owned, checkpoint.seq)
    expect(await Bun.file(join(project, 'a.txt')).text()).toBe('before accounts')
    await owned.release()
  })

  test('another owner cannot take a row already owned; the row and its owner stay as they were', async () => {
    const { project, data } = tempBase()
    const ws = await open(data)
    await (await ws.bind('ws', project, 's1', 'user-a')).release()
    const error = await rejection(ws.bind('ws', project, 's1', 'user-b'))
    expect(error.code).toBe('owner_mismatch')
    expect(error.message).toBe('owner_mismatch: workspace ws belongs to another account')
    expect(rows(data)).toEqual([{ workspace: 'ws', user_id: 'user-a' }])
    await (await ws.bind('ws', project, 's1')).release()
    await (await ws.bind('ws', project, 's1', 'user-a')).release()
    expect(rows(data)).toEqual([{ workspace: 'ws', user_id: 'user-a' }])
  })

  test('the runtime passes the owner through, including on a reused binding', async () => {
    const { project, data } = runtimeBase()
    const runtime = await openRuntime(data)
    const sh = (script: string) => ({ argv: ['sh', '-c', script], cwd: '', limits: { timeoutMs: 10_000 } })
    await (await runtime.start({ workspace: 'ws', projectRoot: project, spec: sh('true') })).exit
    expect(rows(data)).toEqual([{ workspace: 'ws', user_id: null }])
    await (await runtime.start({ workspace: 'ws', projectRoot: project, owner: 'user-a', spec: sh('true') })).exit
    expect(rows(data)).toEqual([{ workspace: 'ws', user_id: 'user-a' }])
    const error = await rejection(runtime.start({ workspace: 'ws', projectRoot: project, owner: 'user-b', spec: sh('true') }))
    expect(error.code).toBe('owner_mismatch')
    expect(rows(data)).toEqual([{ workspace: 'ws', user_id: 'user-a' }])
  })
})
