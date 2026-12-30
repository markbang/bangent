import type { SessionResult } from '@bangent/protocol'
import { FollowUps } from '../follow-ups/store'
import { ProjectBrief } from '../projects/project-brief'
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
  result?: SessionResult
  updatedAt: number
  createdAt: number
}

/** The last row of a page: the position the next page continues after. */
export type SessionCursor = { updatedAt: number; createdAt: number; id: string }

/** A page of the rail, and where the page after it starts unless this is the last one. */
export type SessionPage = { rows: Array<SessionRow>; next: SessionCursor | undefined }

export type SessionQuery = { archived: boolean; cwd?: string; q?: string; before?: SessionCursor; limit: number }

export type SessionCounts = { counts: Array<{ cwd: string; count: number }>; archived: number }

type Row = { session_id: string; title: string; cwd: string | null; pi_session_file: string | null; draft: string; archived: 0 | 1; shared: 0 | 1; prompted: 0 | 1; result_id: string | null; result_outcome: SessionResult['outcome'] | null; updated_at: number; created_at: number }

const columns = 'session_id, title, cwd, pi_session_file, draft, archived, shared, prompted, result_id, result_outcome, updated_at, created_at'

/** A session the account can see: placed in a directory and not deleted. */
const live = 'cwd IS NOT NULL AND deleted_at IS NULL'

/** A deleted session waiting for its restore window to close. */
export type DeletedSession = { id: string; piSessionFile: string | undefined; deletedAt: number }

/** A page cursor as it travels in a query string: three numbers and an id, joined by `:`, which an id cannot hold. */
export function formatPageCursor({ updatedAt, createdAt, id }: SessionCursor): string {
  return `${updatedAt}:${createdAt}:${id}`
}

export function parsePageCursor(raw: string): SessionCursor | undefined {
  const [updatedAt, createdAt, ...rest] = raw.split(':')
  const id = rest.join(':')
  if (!/^\d{1,16}$/.test(updatedAt) || !/^\d{1,16}$/.test(createdAt) || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) {return undefined}
  return { updatedAt: Number(updatedAt), createdAt: Number(createdAt), id }
}

/** Durable sessions in SQLite, each owned by one account. Pi keeps the conversation; a row names its file and directory. */
export class SessionStore {
  readonly #db: Database
  readonly #defaultChanges = new EventTarget()
  readonly #clock = { last: 0 }
  readonly followUps: FollowUps
  readonly #notifications: boolean
  readonly #lifetime = new AbortController()
  readonly closed = this.#lifetime.signal

  /** `path`: the SQLite file, or `:memory:`. Defaults to `BANGENT_DB` or `<cwd>/.data/bangent.sqlite`. */
  constructor({ path, notifications = false }: { path?: string; notifications?: boolean } = {}) {
    this.#db = openDatabase(path)
    this.followUps = new FollowUps(this.#db)
    this.#notifications = notifications
  }

  /** The sessions of one account; every query is limited to its rows. */
  forOwner(userId: string): OwnerSessions {
    return new OwnerSessions(this.#db, userId, this.#clock)
  }

  ownerProject(owner: string, cwd: string) {
    return new ProjectBrief(this.#db, owner, cwd, this.#defaultChanges)
  }

  projectBrief(id: string, cwd: string) {
    const row = this.#db.query<{ user_id: string | null }, [string, string]>('SELECT user_id FROM sessions WHERE session_id = ? AND cwd = ? AND deleted_at IS NULL').get(id, cwd)
    return row?.user_id ? this.ownerProject(row.user_id, cwd) : undefined
  }

  forgetProject(cwd: string) {
    this.#db.query('DELETE FROM project_briefs WHERE cwd = ?').run(cwd)
    this.#db.query('DELETE FROM project_defaults WHERE cwd = ?').run(cwd)
  }

  shared(id: string) {
    return this.#db.query<{ title: string; title_manual: number; pi_session_file: string | null }, [string]>(
      'SELECT title, title_manual, pi_session_file FROM sessions WHERE session_id = ? AND shared = 1 AND deleted_at IS NULL',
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

  ownerOf(id: string) {
    const row = this.#db.query<{ user_id: string | null }, [string]>(`SELECT user_id FROM sessions WHERE session_id = ? AND ${live}`).get(id)
    return row?.user_id ? this.forOwner(row.user_id) : undefined
  }

  /** A new run supersedes the last result. Publish its outcome atomically with clearing the recovery marker. */
  markRun(id: string, running: boolean, result?: SessionResult): void {
    if (result) {
      const now = nextTime(this.#clock)
      this.#db.query(`UPDATE sessions SET run_started_at = NULL, result_id = ?, result_outcome = ?, updated_at = ?,
        notify_at = CASE WHEN archived = 0 AND shared = 0 AND user_id = (SELECT user_id FROM users ORDER BY created_at, rowid LIMIT 1) THEN ? END,
        notify_until = ? WHERE session_id = ? AND ${live}`)
        .run(result.id, result.outcome, now, this.#notifications ? now + 15_000 : null, this.#notifications ? now + 600_000 : null, id)
    } else {
      this.#db.query('UPDATE sessions SET run_started_at = ?, result_id = NULL, result_outcome = NULL, notify_at = NULL WHERE session_id = ?').run(running ? Date.now() : null, id)
    }
  }

  /** Claim one unread result. A crashed sender leaves it eligible for retry in a minute. */
  claimNotification(now: number) {
    if (!this.#notifications) {return null}
    return this.#db.query<SessionResult, [number, number]>(`UPDATE sessions SET notify_at = ?1 WHERE session_id = (
      SELECT session_id FROM sessions WHERE notify_at <= ?2 AND notify_until > ?2 AND ${live}
      AND result_id IS NOT NULL AND shared = 0 AND archived = 0 ORDER BY notify_at LIMIT 1
    ) RETURNING result_id AS id, result_outcome AS outcome`).get(now + 60_000, now)
  }

  finishNotification(resultId: string) {
    this.#db.query('UPDATE sessions SET notify_at = NULL WHERE notify_at IS NOT NULL AND result_id = ?').run(resultId)
  }

  /** Sessions whose run the previous server stopped in the middle of, oldest first (ADR 0020). */
  runsInFlight(): Array<{ id: string; cwd: string; piSessionFile: string | undefined; startedAt: number }> {
    return this.#db
      .query<{ session_id: string; cwd: string; pi_session_file: string | null; run_started_at: number }, []>(
        `SELECT session_id, cwd, pi_session_file, run_started_at FROM sessions WHERE run_started_at IS NOT NULL AND ${live} ORDER BY run_started_at`,
      )
      .all()
      .map((row) => ({ id: row.session_id, cwd: row.cwd, piSessionFile: row.pi_session_file ?? undefined, startedAt: row.run_started_at }))
  }

  /** The file Pi keeps the session's conversation in, once Pi has named it. */
  setPiSessionFile(id: string, file: string): void {
    this.#db.query('UPDATE sessions SET pi_session_file = ? WHERE session_id = ?').run(file, id)
  }

  /** Every deleted session, oldest deletion first: what the restore windows still hold. */
  deleted(): Array<DeletedSession> {
    return this.#db
      .query<{ session_id: string; pi_session_file: string | null; deleted_at: number }, []>(
        'SELECT session_id, pi_session_file, deleted_at FROM sessions WHERE deleted_at IS NOT NULL ORDER BY deleted_at',
      )
      .all()
      .map((row) => ({ id: row.session_id, piSessionFile: row.pi_session_file ?? undefined, deletedAt: row.deleted_at }))
  }

  /** Removes a deleted session's row for good; false when it was restored or is already gone. */
  purge(id: string): boolean {
    return this.#db.query('DELETE FROM sessions WHERE session_id = ? AND deleted_at IS NOT NULL').run(id).changes > 0
  }

  close(): void {
    if (this.closed.aborted) {return}
    this.#lifetime.abort()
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

  waitingChats(ids: Array<string>, cwd?: string) {
    if (!ids.length) {return []}
    return this.#db.query<{ sessionId: string; title: string; cwd: string }, [string, string, string | null]>(`
      SELECT session_id AS sessionId, title, cwd FROM sessions
      WHERE session_id IN (SELECT value FROM json_each(?1)) AND user_id = ?2 AND (?3 IS NULL OR cwd = ?3)
        AND ${live} AND prompted = 1 AND archived = 0 AND shared = 0
      ORDER BY updated_at DESC, session_id
    `).all(JSON.stringify(ids), this.userId, cwd ?? null)
  }

  recentPrivateChats(cwd: string) {
    return this.#db.query<{ sessionId: string; title: string; file: string; createdAt: number }, [string, string]>(`
      SELECT session_id AS sessionId, title, pi_session_file AS file, created_at AS createdAt FROM sessions
      WHERE user_id = ? AND cwd = ? AND ${live} AND archived = 0 AND shared = 0 AND prompted = 1
        AND pi_session_file IS NOT NULL AND run_started_at IS NULL
      ORDER BY updated_at DESC, created_at DESC, session_id DESC LIMIT 8
    `).all(this.userId, cwd)
  }

  /** Every session of the account, deleted ones included, newest first: project deletion removes them all. */
  list(): Array<SessionRow> {
    return this.#db
      .query<Row, [string]>(`SELECT ${columns} FROM sessions WHERE user_id = ? AND cwd IS NOT NULL ORDER BY updated_at DESC, created_at DESC, session_id DESC`)
      .all(this.userId)
      .map(toSession)
  }

  /**
   * One page of the rail: live sessions that have messages (or archived ones), in one project or all, whose title or
   * directory holds `q`. Newest first, continuing after `before`.
   */
  page({ archived, cwd, q, before, limit }: SessionQuery): SessionPage {
    const sql = [
      `SELECT ${columns} FROM sessions WHERE user_id = ? AND ${live} AND ${archived ? 'archived = 1' : 'archived = 0 AND prompted = 1'}`,
      cwd === undefined ? '' : ' AND cwd = ?',
      q === undefined ? '' : ' AND (instr(lower(title), ?) > 0 OR instr(lower(cwd), ?) > 0)',
      before === undefined ? '' : ' AND (updated_at, created_at, session_id) < (?, ?, ?)',
      ' ORDER BY updated_at DESC, created_at DESC, session_id DESC LIMIT ?',
    ].join('')
    const args: Array<string | number> = [this.userId]
    if (cwd !== undefined) {args.push(cwd)}
    if (q !== undefined) {args.push(q, q)}
    if (before !== undefined) {args.push(before.updatedAt, before.createdAt, before.id)}
    args.push(limit + 1)
    const rows = this.#db.query<Row, Array<string | number>>(sql).all(...args).map(toSession)
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return { rows: page, next: rows.length > limit && last ? { updatedAt: last.updatedAt, createdAt: last.createdAt, id: last.id } : undefined }
  }

  /** Live sessions per directory, and how many are archived: the scope picker's counts, read without the rows. */
  counts(): SessionCounts {
    const counts = this.#db
      .query<{ cwd: string; count: number }, [string]>(
        `SELECT cwd, count(*) AS count FROM sessions WHERE user_id = ? AND ${live} AND archived = 0 AND prompted = 1 GROUP BY cwd`,
      )
      .all(this.userId)
    const { count: archived } = this.#db
      .query<{ count: number }, [string]>(`SELECT count(*) AS count FROM sessions WHERE user_id = ? AND ${live} AND archived = 1`)
      .get(this.userId) ?? { count: 0 }
    return { counts, archived }
  }

  /** A title given at creation counts as a manual one, so the first prompt does not replace it. */
  create({ cwd, title, piSessionFile }: { cwd: string; title?: string; piSessionFile?: string }): SessionRow {
    const id = crypto.randomUUID()
    const now = nextTime(this.#clock)
    this.#db
      .query('INSERT INTO sessions (session_id, user_id, title, title_manual, cwd, pi_session_file, prompted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.userId, title ?? untitled, title === undefined ? 0 : 1, cwd, piSessionFile ?? null, piSessionFile === undefined ? 0 : 1, now, now)
    const session = this.get(id)
    if (!session) { throw new Error(`Created session ${id} is missing.`) }
    return session
  }

  get(id: string): SessionRow | undefined {
    const row = this.#db.query<Row, [string, string]>(`SELECT ${columns} FROM sessions WHERE session_id = ? AND user_id = ? AND ${live}`).get(id, this.userId)
    return row ? toSession(row) : undefined
  }

  /** A prompt was sent: the session has messages, moves to the top, and is titled from its first prompt unless renamed. */
  prompted(id: string, text: string, timeZone?: string): void {
    const generated = makeSessionTitle(text) ?? 'Message'
    this.#db
      .query(
        "UPDATE sessions SET prompted = 1, time_zone = COALESCE(?5, time_zone), updated_at = ?1, auto_title = CASE WHEN auto_title = '' THEN ?2 ELSE auto_title END, title = CASE WHEN title_manual = 0 AND auto_title = '' THEN ?2 ELSE title END WHERE session_id = ?3 AND user_id = ?4",
      )
      .run(nextTime(this.#clock), generated, id, this.userId, timeZone ?? null)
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
    this.#db.query('UPDATE sessions SET shared = ?1, notify_at = CASE WHEN ?1 = 0 THEN notify_at END WHERE session_id = ?2 AND user_id = ?3').run(shared ? 1 : 0, id, this.userId)
    return this.get(id)
  }

  setArchived(id: string, archived: boolean): SessionRow | undefined {
    this.#db.query('UPDATE sessions SET archived = ?1, notify_at = CASE WHEN ?1 = 0 THEN notify_at END WHERE session_id = ?2 AND user_id = ?3').run(archived ? 1 : 0, id, this.userId)
    return this.get(id)
  }

  acknowledgeResult(id: string, resultId: string): boolean {
    return this.#db.query(`UPDATE sessions SET result_id = NULL, result_outcome = NULL, notify_at = NULL WHERE session_id = ? AND user_id = ? AND result_id = ? AND ${live}`)
      .run(id, this.userId, resultId).changes > 0
  }

  clearSentDraft(id: string, previous: string): void {
    this.#db.query("UPDATE sessions SET draft = '' WHERE session_id = ? AND user_id = ? AND draft = ?").run(id, this.userId, previous)
  }

  saveDraft(id: string, draft: string): boolean {
    return this.#db.query('UPDATE sessions SET draft = ? WHERE session_id = ? AND user_id = ?').run(draft, id, this.userId).changes > 0
  }

  /** Removes the row at once: for a project's sessions, whose files go with the project. */
  delete(id: string): boolean {
    return this.#db.query('DELETE FROM sessions WHERE session_id = ? AND user_id = ?').run(id, this.userId).changes > 0
  }

  /**
   * Hides a session until it is restored or its restore window closes, and ends any run it had in flight so a restore never
   * resumes one; returns when it was deleted.
   */
  markDeleted(id: string): number | undefined {
    const at = Date.now()
    return this.#db.query(`UPDATE sessions SET deleted_at = ?, run_started_at = NULL, notify_at = NULL WHERE session_id = ? AND user_id = ? AND ${live}`).run(at, id, this.userId).changes > 0 ? at : undefined
  }

  /** Brings back a deleted session whose window is still open. */
  restore(id: string): SessionRow | undefined {
    const changed = this.#db
      .query('UPDATE sessions SET deleted_at = NULL WHERE session_id = ? AND user_id = ? AND cwd IS NOT NULL AND deleted_at IS NOT NULL')
      .run(id, this.userId).changes
    return changed > 0 ? this.get(id) : undefined
  }
}

/** Strictly increasing milliseconds, so two writes in the same millisecond still order. */
function nextTime(clock: { last: number }): number {
  clock.last = Math.max(Date.now(), clock.last + 1)
  return clock.last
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
    ...(row.result_id && row.result_outcome && { result: { id: row.result_id, outcome: row.result_outcome } }),
    updatedAt: row.updated_at,
    createdAt: row.created_at,
  }
}
