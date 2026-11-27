import type { Database } from 'bun:sqlite'
import type { UIMessage } from 'ai'
import { openDatabase } from '../db/database'
import { makeSessionTitle } from './title'

export type SessionSummary = { id: string; title: string }

export type SessionListEntry = SessionSummary & { hasMessages: boolean }

export type SessionState = { session: SessionSummary; messages: UIMessage[]; draft: string; model: string }

export type SessionUpdate = { messages: UIMessage[]; draft: string; model: string }

export type SessionStoreOptions = {
  /** SQLite file, or `:memory:`. Defaults to `BANGENT_DB` or `<cwd>/.data/bangent.sqlite`. */
  path?: string
  defaultModel?: string
}

export const defaultSessionModel = 'claude-sonnet-4.5'

export const untitled = 'Untitled'

type SessionRow = { session_id: string; title: string; messages: string; draft: string; model: string }

/** Durable sessions in SQLite: the conversation, the unsent draft and the picked model. */
export class SessionStore {
  readonly #db: Database
  readonly #defaultModel: string
  #lastTime = 0
  #closed = false

  constructor({ path, defaultModel = defaultSessionModel }: SessionStoreOptions = {}) {
    this.#db = openDatabase(path)
    this.#defaultModel = defaultModel
  }

  list(): SessionListEntry[] {
    return this.#db
      .query<{ session_id: string; title: string; has_messages: 0 | 1 }, []>(
        "SELECT session_id, title, messages <> '[]' AS has_messages FROM sessions ORDER BY updated_at DESC, created_at DESC, rowid DESC",
      )
      .all()
      .map((row) => ({ id: row.session_id, title: row.title, hasMessages: row.has_messages === 1 }))
  }

  /** A title given at creation counts as a manual one, so the first message does not replace it. */
  create({ title, model = this.#defaultModel }: { title?: string; model?: string } = {}): SessionSummary {
    const id = `session-${crypto.randomUUID()}`
    const now = this.#now()
    this.#db
      .query('INSERT INTO sessions (session_id, title, title_manual, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, title ?? untitled, title === undefined ? 0 : 1, model, now, now)
    return { id, title: title ?? untitled }
  }

  /** Titles the session from its first message, once; a manual title stays visible. */
  autoTitle(id: string, text: string): SessionSummary | undefined {
    const row = this.#titleRow(id)
    if (!row) return undefined
    const generated = makeSessionTitle(text)
    if (generated !== null && row.auto_title === '') {
      this.#db
        .query('UPDATE sessions SET auto_title = ?1, title = CASE WHEN title_manual = 0 THEN ?1 ELSE title END, updated_at = ?2 WHERE session_id = ?3')
        .run(generated, this.#now(), id)
    }
    return this.#summary(id)
  }

  /** A non-empty title is manual; an empty one falls back to the automatic title, else Untitled. */
  rename(id: string, title: string): SessionSummary | undefined {
    const row = this.#titleRow(id)
    if (!row) return undefined
    const trimmed = title.trim()
    if (trimmed === '') {
      this.#db
        .query('UPDATE sessions SET title = ?, title_manual = 0, updated_at = ? WHERE session_id = ?')
        .run(row.auto_title === '' ? untitled : row.auto_title, this.#now(), id)
    } else {
      this.#db.query('UPDATE sessions SET title = ?, title_manual = 1, updated_at = ? WHERE session_id = ?').run(trimmed, this.#now(), id)
    }
    return this.#summary(id)
  }

  get(id: string): SessionState | undefined {
    const row = this.#db
      .query<SessionRow, [string]>('SELECT session_id, title, messages, draft, model FROM sessions WHERE session_id = ?')
      .get(id)
    if (!row) return undefined
    return {
      session: { id: row.session_id, title: row.title },
      messages: JSON.parse(row.messages) as UIMessage[],
      draft: row.draft,
      model: row.model,
    }
  }

  save(id: string, { messages, draft, model }: SessionUpdate): SessionState {
    const updated = this.#db
      .query('UPDATE sessions SET messages = ?, draft = ?, model = ?, updated_at = ? WHERE session_id = ?')
      .run(JSON.stringify(messages), draft, model, this.#now(), id)
    if (updated.changes === 0) throw new Error(`Unknown session ${id}`)
    return this.get(id)!
  }

  delete(id: string): boolean {
    return this.#db.query('DELETE FROM sessions WHERE session_id = ?').run(id).changes > 0
  }

  #titleRow(id: string): { auto_title: string } | undefined {
    return this.#db.query<{ auto_title: string }, [string]>('SELECT auto_title FROM sessions WHERE session_id = ?').get(id) ?? undefined
  }

  #summary(id: string): SessionSummary | undefined {
    const row = this.#db.query<{ session_id: string; title: string }, [string]>('SELECT session_id, title FROM sessions WHERE session_id = ?').get(id)
    return row ? { id: row.session_id, title: row.title } : undefined
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#db.close()
  }

  /** Strictly increasing milliseconds, so two writes in the same millisecond still order. */
  #now(): number {
    this.#lastTime = Math.max(Date.now(), this.#lastTime + 1)
    return this.#lastTime
  }
}
