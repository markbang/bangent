import type { Database } from 'bun:sqlite'
import { openDatabase } from '@bangent/internal/database'
import { usageReport } from '@bangent/internal/usage-report'
import type { Group } from '@bangent/internal/usage-report'
import type { UsageReport } from '@bangent/protocol'
import type { UsageRecord } from './entries'

export { dayFormat } from '@bangent/internal/usage-report'

/** Model calls from Pi's session files, kept after their session is deleted (ADR 0028). */
export class UsageStore {
  readonly #db: Database
  #closed = false

  /** `path`: the SQLite file, or `:memory:`. Defaults to `BANGENT_DB` or `<cwd>/.data/bangent.sqlite`. */
  constructor({ path }: { path?: string } = {}) {
    this.#db = openDatabase(path)
  }

  /** Adds the calls not yet stored, as the account that owns `sessionId` now; a call already stored is left as it is. */
  record(sessionId: string, cwd: string, records: ReadonlyArray<UsageRecord>): void {
    if (records.length === 0) {return}
    const insert = this.#db.query(
      `INSERT OR IGNORE INTO usage (usage_id, user_id, session_id, cwd, kind, provider, model, at, input, output, cache_read, cache_write, cost)
       VALUES (?, (SELECT user_id FROM sessions WHERE session_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    this.#db.transaction(() => {
      for (const r of records) {insert.run(r.id, sessionId, sessionId, cwd, r.kind, r.provider, r.model, r.at, r.input, r.output, r.cacheRead, r.cacheWrite, r.cost)}
    })()
  }

  /** Sessions whose file was written before usage was recorded (migration 0013). */
  pending(): Array<{ id: string; cwd: string; file: string }> {
    return this.#db
      .query<{ session_id: string; cwd: string; pi_session_file: string }, []>(
        'SELECT session_id, cwd, pi_session_file FROM sessions WHERE usage_pending = 1 AND cwd IS NOT NULL AND pi_session_file IS NOT NULL ORDER BY created_at',
      )
      .all()
      .map((row) => ({ id: row.session_id, cwd: row.cwd, file: row.pi_session_file }))
  }

  settle(sessionId: string): void {
    this.#db.query('UPDATE sessions SET usage_pending = 0 WHERE session_id = ?').run(sessionId)
  }

  report(userId: string, timeZone: string, project: (cwd: string) => string, now = Date.now()): UsageReport {
    return usageReport(timeZone, now, project, (bucket, start, end) => this.#db
      .query<Group, [number, string, number, number]>(
        `SELECT at / ? AS bucket, provider, model, cwd, SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cache_read,
                SUM(cache_write) AS cache_write, SUM(cost) AS cost, COUNT(*) AS calls
         FROM usage WHERE user_id = ? AND at >= ? AND at < ?
         GROUP BY bucket, provider, model, cwd`,
      )
      .all(bucket, userId, start, end))
  }

  close(): void {
    if (this.#closed) {return}
    this.#closed = true
    this.#db.close()
  }
}
