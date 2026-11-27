import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RunStore } from '../server/chat/run-store'

const tempDirs: string[] = []
const stores: RunStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-store-'))
  tempDirs.push(dir)
  return join(dir, 'nested', 'bangent.sqlite')
}

function open(options: ConstructorParameters<typeof RunStore>[0]): RunStore {
  const store = new RunStore(options)
  stores.push(store)
  return store
}

function finishedRun(store: RunStore, id: string): void {
  store.create(id)
  store.append(id, { type: 'start' })
  store.finish(id)
}

const eventCount = (path: string, runId: string) => {
  const db = new Database(path, { readonly: true })
  try {
    return db.query<{ n: number }, [string]>('SELECT count(*) AS n FROM events WHERE run_id = ?').get(runId)!.n
  } finally {
    db.close()
  }
}

describe('RunStore on SQLite', () => {
  test('a fresh database and a second startup both migrate to the latest version', () => {
    const path = tempDbPath()
    open({ path }).close()
    open({ path }).close()
    const db = new Database(path, { readonly: true })
    expect(db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version).toBe(5)
    db.close()
  })

  test('append returns the next seq and read replays after the cursor', async () => {
    const store = open({ path: ':memory:' })
    store.create('r')
    expect(store.append('r', { type: 'start' })).toBe(1)
    expect(store.append('r', { type: 'start-step' })).toBe(2)
    store.finish('r')
    expect(() => store.append('r', { type: 'finish' })).toThrow('finished')

    const read = await Array.fromAsync(store.read('r', 1))
    expect(read).toEqual([{ seq: 2, chunk: { type: 'start-step' } }])
  })

  test('over maxRuns, the oldest finished run and its events are deleted', () => {
    const path = tempDbPath()
    const store = open({ path, maxRuns: 2 })
    finishedRun(store, 'oldest')
    finishedRun(store, 'middle')
    finishedRun(store, 'newest')

    expect(store.has('oldest')).toBe(false)
    expect(eventCount(path, 'oldest')).toBe(0)
    expect(store.has('middle')).toBe(true)
    expect(store.has('newest')).toBe(true)
    expect(eventCount(path, 'newest')).toBe(1)
  })

  test('an active run is never evicted', () => {
    const store = open({ path: ':memory:', maxRuns: 1 })
    store.create('active')
    finishedRun(store, 'done')
    expect(store.has('active')).toBe(true)
    expect(store.has('done')).toBe(false)

    store.create('second-active')
    expect(store.has('active')).toBe(true)
    expect(store.has('second-active')).toBe(true)
  })

  test('a run left active by a previous process ends with an error chunk on restart', async () => {
    const path = tempDbPath()
    const first = open({ path })
    first.create('cut')
    first.append('cut', { type: 'start' })
    first.close()

    const second = open({ path })
    expect(second.isDone('cut')).toBe(true)
    const read = await Array.fromAsync(second.read('cut', 0))
    expect(read.map(({ chunk }) => chunk.type)).toEqual(['start', 'error'])
  })

  test('a live reader receives chunks appended after it started', async () => {
    const store = open({ path: ':memory:' })
    store.create('live')
    const reading = Array.fromAsync(store.read('live', 0))
    await Bun.sleep(1)
    store.append('live', { type: 'start' })
    store.finish('live')
    expect((await reading).map(({ seq }) => seq)).toEqual([1])
  })
})
