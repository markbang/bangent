import type { Database } from 'bun:sqlite'
import type { UIMessage } from 'ai'
import { openDatabase } from '../db/database'
import { fallbackTitleFromJson, fallbackTitleFromMessages, makeSessionTitle } from './title'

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

/** Durable sessions in SQLite, each owned by one account: the conversation, the unsent draft and the picked model. */
export class SessionStore {
  readonly #db: Database
  readonly #defaultModel: string
  readonly #clock = { last: 0 }
  #closed = false

  constructor({ path, defaultModel = defaultSessionModel }: SessionStoreOptions = {}) {
    this.#db = openDatabase(path)
    this.#defaultModel = defaultModel
  }

  /** The sessions of one account; every query is limited to its rows. */
  forOwner(userId: string): OwnerSessions {
    return new OwnerSessions(this.#db, userId, this.#defaultModel, this.#clock)
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#db.close()
  }
}

export class OwnerSessions {
  readonly #db: Database
  readonly #defaultModel: string
  readonly #clock: { last: number }
  readonly userId: string

  constructor(db: Database, userId: string, defaultModel: string, clock: { last: number }) {
    this.#db = db
    this.userId = userId
    this.#defaultModel = defaultModel
    this.#clock = clock
  }

  list(): SessionListEntry[] {
    return this.#db
      .query<{ session_id: string; title: string; has_messages: 0 | 1 }, [string]>(
        "SELECT session_id, title, messages <> '[]' AS has_messages FROM sessions WHERE user_id = ? ORDER BY updated_at DESC, created_at DESC, rowid DESC",
      )
      .all(this.userId)
      .map((row) => ({ id: row.session_id, title: row.title, hasMessages: row.has_messages === 1 }))
  }

  /** A title given at creation counts as a manual one, so the first message does not replace it. */
  create({ title, model = this.#defaultModel }: { title?: string; model?: string } = {}): SessionSummary {
    const id = `session-${crypto.randomUUID()}`
    const now = this.#now()
    this.#db
      .query('INSERT INTO sessions (session_id, user_id, title, title_manual, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.userId, title ?? untitled, title === undefined ? 0 : 1, model, now, now)
    return { id, title: title ?? untitled }
  }

  /** Titles the session from its first message, once; a manual title stays visible. */
  autoTitle(id: string, text: string): SessionSummary | undefined {
    const row = this.#titleRow(id)
    if (!row) return undefined
    const fallback = fallbackTitleFromJson(row.messages)
    const staleAuto = fallback !== null && row.auto_title === untitled
    if (row.auto_title !== '' && !staleAuto) return this.#summary(id)
    const made = makeSessionTitle(text)
    const generated = made === untitled && fallback !== null ? fallback : made
    if (generated !== null) {
      this.#db
        .query('UPDATE sessions SET auto_title = ?1, title = CASE WHEN title_manual = 0 THEN ?1 ELSE title END, updated_at = ?2 WHERE session_id = ?3 AND user_id = ?4')
        .run(generated, this.#now(), id, this.userId)
      return this.#summary(id)
    }
    if (fallback !== null) {
      this.#db
        .query(
          "UPDATE sessions SET title = CASE WHEN title_manual = 0 THEN ?1 ELSE title END, auto_title = CASE WHEN auto_title = ?2 THEN '' ELSE auto_title END, updated_at = ?3 WHERE session_id = ?4 AND user_id = ?5 AND ((title_manual = 0 AND title <> ?1) OR auto_title = ?2)",
        )
        .run(fallback, untitled, this.#now(), id, this.userId)
    }
    return this.#summary(id)
  }

  /**
   * A non-empty title is manual. An empty one, or `Untitled` once there are messages, falls back to
   * the automatic title, else the first message, else Untitled.
   */
  rename(id: string, title: string): SessionSummary | undefined {
    const row = this.#titleRow(id)
    if (!row) return undefined
    const trimmed = title.trim()
    const fromMessages = fallbackTitleFromJson(row.messages)
    if (trimmed === '' || (trimmed === untitled && fromMessages !== null)) {
      this.#db
        .query('UPDATE sessions SET title = ?, title_manual = 0, updated_at = ? WHERE session_id = ? AND user_id = ?')
        .run((fromMessages !== null && row.auto_title === untitled ? '' : row.auto_title) || fromMessages || untitled, this.#now(), id, this.userId)
    } else {
      this.#db.query('UPDATE sessions SET title = ?, title_manual = 1, updated_at = ? WHERE session_id = ? AND user_id = ?').run(trimmed, this.#now(), id, this.userId)
    }
    return this.#summary(id)
  }

  get(id: string): SessionState | undefined {
    const row = this.#db
      .query<SessionRow, [string, string]>('SELECT session_id, title, messages, draft, model FROM sessions WHERE session_id = ? AND user_id = ?')
      .get(id, this.userId)
    if (!row) return undefined
    return {
      session: { id: row.session_id, title: row.title },
      messages: JSON.parse(row.messages) as UIMessage[],
      draft: row.draft,
      model: row.model,
    }
  }

  /** Saving the first messages of an Untitled session titles it from them until an automatic title exists. */
  save(id: string, { messages, draft, model }: SessionUpdate): SessionState {
    const fallback = messages.length > 0 ? fallbackTitleFromMessages(messages) : null
    const updated = this.#db
      .query(
        'UPDATE sessions SET messages = ?1, draft = ?2, model = ?3, updated_at = ?4, title = CASE WHEN ?5 IS NOT NULL AND title = ?6 THEN ?5 ELSE title END, auto_title = CASE WHEN ?5 IS NOT NULL AND auto_title = ?6 THEN ?5 ELSE auto_title END WHERE session_id = ?7 AND user_id = ?8',
      )
      .run(JSON.stringify(messages), draft, model, this.#now(), fallback, untitled, id, this.userId)
    if (updated.changes === 0) throw new Error(`Unknown session ${id}`)
    return this.get(id)!
  }

  delete(id: string): boolean {
    return this.#db.query('DELETE FROM sessions WHERE session_id = ? AND user_id = ?').run(id, this.userId).changes > 0
  }

  #titleRow(id: string): { auto_title: string; messages: string } | undefined {
    return (
      this.#db.query<{ auto_title: string; messages: string }, [string, string]>('SELECT auto_title, messages FROM sessions WHERE session_id = ? AND user_id = ?').get(id, this.userId) ??
      undefined
    )
  }

  #summary(id: string): SessionSummary | undefined {
    const row = this.#db.query<{ session_id: string; title: string }, [string, string]>('SELECT session_id, title FROM sessions WHERE session_id = ? AND user_id = ?').get(id, this.userId)
    return row ? { id: row.session_id, title: row.title } : undefined
  }

  /** Strictly increasing milliseconds, so two writes in the same millisecond still order. */
  #now(): number {
    this.#clock.last = Math.max(Date.now(), this.#clock.last + 1)
    return this.#clock.last
  }
}
