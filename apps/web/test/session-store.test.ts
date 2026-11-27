import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UIMessage } from 'ai'
import { defaultSessionModel, SessionStore } from '../server/sessions/session-store'
import { defaultModel } from '../src/chat/composer-model'

const tempDirs: string[] = []
const stores: SessionStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-sessions-'))
  tempDirs.push(dir)
  return join(dir, 'nested', 'bangent.sqlite')
}

function open(path: string): SessionStore {
  const store = new SessionStore({ path })
  stores.push(store)
  return store
}

const messages: UIMessage[] = [
  { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'persist me' }] },
  { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'You said: persist me', state: 'done' }] },
]

describe('SessionStore on SQLite', () => {
  test('the server default model matches the client default', () => {
    expect(defaultSessionModel).toBe(defaultModel)
  })

  test('create starts an empty Untitled session on the default model', () => {
    const store = open(tempDbPath())
    const session = store.create()
    expect(session).toEqual({ id: expect.stringMatching(/^[A-Za-z0-9_-]{1,80}$/), title: 'Untitled' })
    expect(store.get(session.id)).toEqual({ session, messages: [], draft: '', model: 'claude-sonnet-4.5' })
    expect(store.create({ title: 'Named', model: 'gpt-5.1' })).toMatchObject({ title: 'Named' })
  })

  test('save replaces messages, draft and model; unknown ids are refused', () => {
    const store = open(tempDbPath())
    const { id } = store.create()
    expect(store.save(id, { messages, draft: 'half typed', model: 'gpt-5.1' })).toEqual({
      session: { id, title: 'Untitled' },
      messages,
      draft: 'half typed',
      model: 'gpt-5.1',
    })
    expect(store.get('missing')).toBeUndefined()
    expect(() => store.save('missing', { messages, draft: '', model: 'gpt-5.1' })).toThrow('Unknown session missing')
  })

  test('list puts the most recently updated session first', () => {
    const store = open(tempDbPath())
    const first = store.create({ title: 'first' })
    const second = store.create({ title: 'second' })
    expect(store.list().map((session) => session.title)).toEqual(['second', 'first'])
    store.save(first.id, { messages: [], draft: 'x', model: 'gpt-5.1' })
    expect(store.list().map((session) => session.id)).toEqual([first.id, second.id])
    store.save(second.id, { messages, draft: '', model: 'gpt-5.1' })
    expect(store.list()).toEqual([
      { ...second, hasMessages: true },
      { ...first, hasMessages: false },
    ])
  })

  test('delete removes only the named session', () => {
    const store = open(tempDbPath())
    const keep = store.create()
    const drop = store.create()
    expect(store.delete(drop.id)).toBe(true)
    expect(store.delete(drop.id)).toBe(false)
    expect(store.list()).toEqual([{ ...keep, hasMessages: false }])
  })

  test('a restart reopens the same file with title, messages, draft and model intact', () => {
    const path = tempDbPath()
    const before = open(path)
    const older = before.create({ title: 'older' })
    const session = before.create({ title: 'Restart me' })
    before.save(session.id, { messages, draft: 'still here', model: 'deepseek-v3.2' })
    before.close()

    const after = open(path)
    expect(after.list()).toEqual([
      { ...session, hasMessages: true },
      { ...older, hasMessages: false },
    ])
    expect(after.get(session.id)).toEqual({ session, messages, draft: 'still here', model: 'deepseek-v3.2' })

    const db = new Database(path, { readonly: true })
    expect(db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version).toBe(3)
    db.close()
  })
})

describe('session titles', () => {
  const first = 'please refactor the session store so that titles persist across restarts'
  const firstTitle = 'please refactor the session store so that titles…'

  test('the first message titles the session once; later messages do not change it', () => {
    const store = open(tempDbPath())
    const { id } = store.create()
    expect(store.autoTitle(id, '   ')).toEqual({ id, title: 'Untitled' })
    expect(store.autoTitle(id, first)).toEqual({ id, title: firstTitle })
    expect(store.autoTitle(id, 'a different second message')).toEqual({ id, title: firstTitle })
    expect(store.list()).toEqual([{ id, title: firstTitle, hasMessages: false }])
  })

  test('a manual rename wins; renaming to empty falls back to the automatic title', () => {
    const store = open(tempDbPath())
    const { id } = store.create()
    store.autoTitle(id, first)
    expect(store.rename(id, '  Store refactor  ')).toEqual({ id, title: 'Store refactor' })
    expect(store.rename(id, '')).toEqual({ id, title: firstTitle })
  })

  test('a manual title before the first message stays, and empty falls back to Untitled without an automatic title', () => {
    const store = open(tempDbPath())
    const { id } = store.create()
    expect(store.rename(id, ' ')).toEqual({ id, title: 'Untitled' })
    expect(store.rename(id, 'Mine')).toEqual({ id, title: 'Mine' })
    expect(store.autoTitle(id, first)).toEqual({ id, title: 'Mine' })
    expect(store.rename(id, '')).toEqual({ id, title: firstTitle })
  })

  test('unknown ids answer undefined', () => {
    const store = open(tempDbPath())
    expect(store.autoTitle('missing', first)).toBeUndefined()
    expect(store.rename('missing', 'x')).toBeUndefined()
  })

  test('titles and the manual flag survive a reopen', () => {
    const path = tempDbPath()
    const before = open(path)
    const auto = before.create()
    const manual = before.create()
    before.autoTitle(auto.id, first)
    before.rename(manual.id, 'Pinned name')
    before.save(auto.id, { messages, draft: '', model: 'gpt-5.1' })
    before.close()

    const after = open(path)
    expect(after.get(auto.id)?.session).toEqual({ id: auto.id, title: firstTitle })
    expect(after.autoTitle(manual.id, first)).toEqual({ id: manual.id, title: 'Pinned name' })
    expect(after.rename(manual.id, '')).toEqual({ id: manual.id, title: firstTitle })
  })
})
