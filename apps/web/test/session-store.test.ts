import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UIMessage } from 'ai'
import { defaultSessionModel, type OwnerSessions, SessionStore } from '../server/sessions/session-store'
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

/** One account's sessions; `close` closes the whole store, as a restart does. */
function open(path: string, owner = 'user-a'): OwnerSessions & { close(): void } {
  const store = new SessionStore({ path })
  stores.push(store)
  return Object.assign(store.forOwner(owner), { close: () => store.close() })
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
      session: { id, title: 'persist me' },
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
    expect(db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version).toBe(7)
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

  test('saved messages title an Untitled session until the automatic title replaces it', () => {
    const store = open(tempDbPath())
    const { id } = store.create()
    store.save(id, { messages, draft: '', model: 'gpt-5.1' })
    expect(store.list()).toEqual([{ id, title: 'persist me', hasMessages: true }])
    expect(store.autoTitle(id, first)).toEqual({ id, title: firstTitle })
  })

  test('without an automatic title, empty or Untitled renames fall back to the first message', () => {
    const store = open(tempDbPath())
    const { id } = store.create()
    store.save(id, { messages, draft: '', model: 'gpt-5.1' })
    expect(store.rename(id, 'Mine')).toEqual({ id, title: 'Mine' })
    expect(store.rename(id, '')).toEqual({ id, title: 'persist me' })
    expect(store.rename(id, 'Untitled')).toEqual({ id, title: 'persist me' })
    expect(store.autoTitle(id, '  ')).toEqual({ id, title: 'persist me' })
  })

  test('a file-only first message is titled by its file name', () => {
    const store = open(tempDbPath())
    const { id } = store.create()
    const file: UIMessage[] = [{ id: 'u1', role: 'user', parts: [{ type: 'file', mediaType: 'text/plain', filename: 'notes.txt', url: '/x' }] }]
    expect(store.save(id, { messages: file, draft: '', model: 'gpt-5.1' }).session.title).toBe('notes.txt')
  })

  test('a first message of literally Untitled never leaves the session Untitled', () => {
    const store = open(tempDbPath())
    const { id } = store.create()
    expect(store.autoTitle(id, 'Untitled')).toEqual({ id, title: 'Untitled' })
    const literal: UIMessage[] = [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Untitled' }] }]
    expect(store.save(id, { messages: literal, draft: '', model: 'gpt-5.1' }).session.title).toBe('Message')
    expect(store.rename(id, '')).toEqual({ id, title: 'Message' })
    expect(store.rename(id, 'Untitled')).toEqual({ id, title: 'Message' })
    expect(store.autoTitle(id, 'Untitled')).toEqual({ id, title: 'Message' })

    const later = store.create()
    store.save(later.id, { messages: literal, draft: '', model: 'gpt-5.1' })
    expect(store.autoTitle(later.id, 'Untitled')).toEqual({ id: later.id, title: 'Message' })
    expect(store.rename(later.id, '')).toEqual({ id: later.id, title: 'Message' })
  })

  test('Untitled stays allowed as a manual title only without messages', () => {
    const store = open(tempDbPath())
    const { id } = store.create()
    expect(store.rename(id, 'Untitled')).toEqual({ id, title: 'Untitled' })
    expect(store.save(id, { messages, draft: '', model: 'gpt-5.1' }).session.title).toBe('persist me')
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

/** A database as migration 0003 left it: version 3, without the account columns of 0006. */
function rewindToVersion3(raw: Database): void {
  for (const table of ['sessions', 'runs', 'attachments']) {
    raw.run(`DROP INDEX IF EXISTS ${table}_user`)
    raw.run(`ALTER TABLE ${table} DROP COLUMN user_id`)
  }
  raw.run('PRAGMA user_version = 3')
}

/** Migrates the file to the latest version, then hands its unowned sessions to `user-a`, as setup does. */
function migrateAndClaim(path: string): void {
  new SessionStore({ path }).close()
  const raw = new Database(path)
  raw.run("UPDATE sessions SET user_id = 'user-a' WHERE user_id IS NULL")
  raw.close()
}

describe('migration 0004', () => {
  test('an old Untitled session with messages is backfilled once on the next open', () => {
    const path = tempDbPath()
    const before = open(path)
    const { id } = before.create()
    before.close()

    const raw = new Database(path)
    raw
      .query("UPDATE sessions SET messages = ?, title = 'Untitled', auto_title = '' WHERE session_id = ?")
      .run(JSON.stringify([{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '  an  old\nconversation from before auto titles existed' }] }]), id)
    rewindToVersion3(raw)
    const updatedAt = raw.query<{ updated_at: number }, [string]>('SELECT updated_at FROM sessions WHERE session_id = ?').get(id)!.updated_at
    raw.close()

    const backfilled = 'an old conversation from before auto tit'
    migrateAndClaim(path)
    const after = open(path)
    expect(after.get(id)?.session).toEqual({ id, title: backfilled })
    expect(after.list()).toEqual([{ id, title: backfilled, hasMessages: true }])
    after.close()

    const check = new Database(path, { readonly: true })
    expect(check.query('SELECT title, auto_title, title_manual, updated_at FROM sessions WHERE session_id = ?').get(id)).toEqual({
      title: backfilled,
      auto_title: '',
      title_manual: 0,
      updated_at: updatedAt,
    })
    expect(check.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version).toBe(7)
    check.close()

    expect(open(path).get(id)?.session).toEqual({ id, title: backfilled })
  })

  test('a stale Untitled auto title is cleared by the migration and ignored afterwards', () => {
    const path = tempDbPath()
    const before = open(path)
    const migrated = before.create()
    const stale = before.create()
    before.close()

    const raw = new Database(path)
    const old = JSON.stringify([{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'old question' }] }])
    raw.query("UPDATE sessions SET messages = ?, title = 'Untitled', auto_title = 'Untitled'").run(old)
    raw.query("UPDATE sessions SET title = 'Kept', title_manual = 1 WHERE session_id = ?").run(stale.id)
    rewindToVersion3(raw)
    raw.close()

    migrateAndClaim(path)
    const after = open(path)
    expect(after.get(migrated.id)?.session).toEqual({ id: migrated.id, title: 'old question' })
    expect(after.rename(migrated.id, '')).toEqual({ id: migrated.id, title: 'old question' })
    expect(after.rename(stale.id, '')).toEqual({ id: stale.id, title: 'old question' })
    expect(after.rename(stale.id, 'Pinned')).toEqual({ id: stale.id, title: 'Pinned' })
    expect(after.autoTitle(stale.id, 'a better first title')).toEqual({ id: stale.id, title: 'Pinned' })
    expect(after.rename(stale.id, '')).toEqual({ id: stale.id, title: 'a better first title' })

    const check = new Database(path, { readonly: true })
    expect(check.query('SELECT auto_title FROM sessions WHERE session_id = ?').get(migrated.id)).toEqual({ auto_title: '' })
    check.close()
  })
})
