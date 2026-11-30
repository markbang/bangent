import type { Database } from 'bun:sqlite'
import { openDatabase } from '@bangent/internal/database'
import { makeSessionTitle } from '@bangent/internal/title'

export const untitled = 'Untitled'

export type SessionRow = {
  id: string
  title: string
  cwd: string
  piSessionFile: string | undefined
  draft: string
  archived: boolean
  shared: boolean
  hasMessages: boolean
  updatedAt: number
}

type Row = { session_id: string; title: string; cwd: string | null; pi_session_file: string | null; draft: string; archived: 0 | 1; shared: 0 | 1; prompted: 0 | 1; updated_at: number }

const columns = 'session_id, title, cwd, pi_session_file, draft, archived, shared, prompted, updated_at'

/** Durable sessions in SQLite, each owned by one account. Pi keeps the conversation; a row names its file and directory. */
export class SessionStore {
  readonly #db: Database
  readonly #clock = { last: 0 }
  #closed = false

  /** `path`: the SQLite file, or `:memory:`. Defaults to `BANGENT_DB` or `<cwd>/.data/bangent.sqlite`. */
  constructor({ path }: { path?: string } = {}) {
    this.#db = openDatabase(path)
  }

  /** The sessions of one account; every query is limited to its rows. */
  forOwner(userId: string): OwnerSessions {
    return new OwnerSessions(this.#db, userId, this.#clock)
  }

  shared(id: string) {
    return this.#db.query<{ title: string; title_manual: number; pi_session_file: string | null }, [string]>(
      'SELECT title, title_manual, pi_session_file FROM sessions WHERE session_id = ? AND shared = 1',
    ).get(id)
  }

  transcriptUsedElsewhere(file: string, cwd: string): boolean {
    return this.#db.query('SELECT 1 FROM sessions WHERE pi_session_file = ? AND cwd IS NOT ? LIMIT 1').get(file, cwd) !== null
  }

  hasForeignSessions(cwd: string, userId: string): boolean {
    return this.#db.query('SELECT 1 FROM sessions WHERE cwd = ? AND user_id IS NOT ? LIMIT 1').get(cwd, userId) !== null
  }

  /** Rows from before a session had a directory, with the Pi session id each had then: the caller decides where they ran. */
  withoutDirectory(): Array<{ id: string; userId: string | undefined; piSessionId: string | undefined }> {
    return this.#db
      .query<{ session_id: string; user_id: string | null; pi_session_id: string | null }, []>(
        'SELECT s.session_id, s.user_id, p.pi_session_id FROM sessions s LEFT JOIN pi_sessions p ON p.session_id = s.session_id WHERE s.cwd IS NULL',
      )
      .all()
      .map((row) => ({ id: row.session_id, userId: row.user_id ?? undefined, piSessionId: row.pi_session_id ?? undefined }))
  }

  /** Sets where a session from before ADR 0013 ran, and its Pi session file if it had one. */
  adopt(id: string, cwd: string, piSessionFile: string | undefined): void {
    this.#db.query('UPDATE sessions SET cwd = ?, pi_session_file = ? WHERE session_id = ? AND cwd IS NULL').run(cwd, piSessionFile ?? null, id)
  }

  /** Pi started (`true`) or settled (`false`) a run in the session. */
  markRun(id: string, running: boolean): void {
    this.#db.query('UPDATE sessions SET run_started_at = ? WHERE session_id = ?').run(running ? Date.now() : null, id)
  }

  /** Sessions whose run the previous server stopped in the middle of, oldest first (ADR 0020). */
  runsInFlight(): Array<{ id: string; cwd: string; piSessionFile: string | undefined; startedAt: number }> {
    return this.#db
      .query<{ session_id: string; cwd: string; pi_session_file: string | null; run_started_at: number }, []>(
        'SELECT session_id, cwd, pi_session_file, run_started_at FROM sessions WHERE run_started_at IS NOT NULL AND cwd IS NOT NULL ORDER BY run_started_at',
      )
      .all()
      .map((row) => ({ id: row.session_id, cwd: row.cwd, piSessionFile: row.pi_session_file ?? undefined, startedAt: row.run_started_at }))
  }

  /** The file Pi keeps the session's conversation in, once Pi has named it. */
  setPiSessionFile(id: string, file: string): void {
    this.#db.query('UPDATE sessions SET pi_session_file = ? WHERE session_id = ?').run(file, id)
  }

  close(): void {
    if (this.#closed) {return}
    this.#closed = true
    this.#db.close()
  }
}

export class OwnerSessions {
  readonly #db: Database
  readonly #clock: { last: number }
  readonly userId: string

  constructor(db: Database, userId: string, clock: { last: number }) {
    this.#db = db
    this.userId = userId
    this.#clock = clock
  }

  list(): Array<SessionRow> {
    return this.#db
      .query<Row, [string]>(`SELECT ${columns} FROM sessions WHERE user_id = ? AND cwd IS NOT NULL ORDER BY updated_at DESC, created_at DESC, rowid DESC`)
      .all(this.userId)
      .map(toSession)
  }

  /** A title given at creation counts as a manual one, so the first prompt does not replace it. */
  create({ cwd, title, piSessionFile }: { cwd: string; title?: string; piSessionFile?: string }): SessionRow {
    const id = crypto.randomUUID()
    const now = this.#now()
    this.#db
      .query('INSERT INTO sessions (session_id, user_id, title, title_manual, cwd, pi_session_file, prompted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.userId, title ?? untitled, title === undefined ? 0 : 1, cwd, piSessionFile ?? null, piSessionFile === undefined ? 0 : 1, now, now)
    const session = this.get(id)
    if (!session) { throw new Error(`Created session ${id} is missing.`) }
    return session
  }

  get(id: string): SessionRow | undefined {
    const row = this.#db.query<Row, [string, string]>(`SELECT ${columns} FROM sessions WHERE session_id = ? AND user_id = ? AND cwd IS NOT NULL`).get(id, this.userId)
    return row ? toSession(row) : undefined
  }

  /** A prompt was sent: the session has messages, moves to the top, and is titled from its first prompt unless renamed. */
  prompted(id: string, text: string): void {
    const generated = makeSessionTitle(text) ?? 'Message'
    this.#db
      .query(
        "UPDATE sessions SET prompted = 1, updated_at = ?1, auto_title = CASE WHEN auto_title = '' THEN ?2 ELSE auto_title END, title = CASE WHEN title_manual = 0 AND auto_title = '' THEN ?2 ELSE title END WHERE session_id = ?3 AND user_id = ?4",
      )
      .run(this.#now(), generated, id, this.userId)
  }

  /** A non-empty title is manual; an empty one goes back to the automatic title, else Untitled. */
  rename(id: string, title: string): SessionRow | undefined {
    const trimmed = title.trim()
    if (trimmed === '') {
      this.#db.query("UPDATE sessions SET title = CASE WHEN auto_title = '' THEN ?1 ELSE auto_title END, title_manual = 0 WHERE session_id = ?2 AND user_id = ?3").run(untitled, id, this.userId)
    } else {
      this.#db.query('UPDATE sessions SET title = ?, title_manual = 1 WHERE session_id = ? AND user_id = ?').run(trimmed, id, this.userId)
    }
    return this.get(id)
  }

  /** Moves an unprompted session to another project directory; returns undefined if not found or already started. */
  setCwd(id: string, cwd: string): SessionRow | undefined {
    const changed = this.#db
      .query('UPDATE sessions SET cwd = ?, pi_session_file = NULL WHERE session_id = ? AND user_id = ? AND prompted = 0')
      .run(cwd, id, this.userId).changes
    return changed > 0 ? this.get(id) : undefined
  }

  setShared(id: string, shared: boolean): SessionRow | undefined {
    this.#db.query('UPDATE sessions SET shared = ? WHERE session_id = ? AND user_id = ?').run(shared ? 1 : 0, id, this.userId)
    return this.get(id)
  }

  setArchived(id: string, archived: boolean): SessionRow | undefined {
    this.#db.query('UPDATE sessions SET archived = ? WHERE session_id = ? AND user_id = ?').run(archived ? 1 : 0, id, this.userId)
    return this.get(id)
  }

  saveDraft(id: string, draft: string): boolean {
    return this.#db.query('UPDATE sessions SET draft = ? WHERE session_id = ? AND user_id = ?').run(draft, id, this.userId).changes > 0
  }

  delete(id: string): boolean {
    return this.#db.query('DELETE FROM sessions WHERE session_id = ? AND user_id = ?').run(id, this.userId).changes > 0
  }

  /** Strictly increasing milliseconds, so two writes in the same millisecond still order. */
  #now(): number {
    this.#clock.last = Math.max(Date.now(), this.#clock.last + 1)
    return this.#clock.last
  }
}

function toSession(row: Row): SessionRow {
  return {
    id: row.session_id,
    title: row.title,
    cwd: row.cwd ?? '',
    piSessionFile: row.pi_session_file ?? undefined,
    draft: row.draft,
    archived: row.archived === 1,
    shared: row.shared === 1,
    hasMessages: row.prompted === 1,
    updatedAt: row.updated_at,
  }
}
