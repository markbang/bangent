import type { Database } from 'bun:sqlite'
import type { UIMessage } from 'ai'
import { openDatabase } from '../db/database'

export type SessionSummary = { id: string; title: string }

export type SessionState = { session: SessionSummary; messages: UIMessage[]; draft: string; model: string }

export type SessionUpdate = { messages: UIMessage[]; draft: string; model: string }

export type SessionStoreOptions = {
  /** SQLite file, or `:memory:`. Defaults to `BANGENT_DB` or `<cwd>/.data/bangent.sqlite`. */
  path?: string
  defaultModel?: string
}

export const defaultSessionModel = 'claude-sonnet-4.5'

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

  list(): SessionSummary[] {
    return this.#db
      .query<{ session_id: string; title: string }, []>(
        'SELECT session_id, title FROM sessions ORDER BY updated_at DESC, created_at DESC, rowid DESC',
      )
      .all()
      .map((row) => ({ id: row.session_id, title: row.title }))
  }

  create({ title = 'Untitled', model = this.#defaultModel }: { title?: string; model?: string } = {}): SessionSummary {
    const id = `session-${crypto.randomUUID()}`
    const now = this.#now()
    this.#db
      .query('INSERT INTO sessions (session_id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, model, now, now)
    return { id, title }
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
