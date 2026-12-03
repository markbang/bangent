import type { Database } from 'bun:sqlite'
import { openDatabase } from '@bangent/internal/database'
import type { ModelUsage, ProjectUsage, UsageDay, UsageReport, UsageTotals } from '@bangent/protocol'
import type { UsageRecord } from './entries'

const dayMs = 24 * 60 * 60_000
/** Every time zone's offset is a whole number of these, so a bucket never straddles a local midnight. */
const bucketMs = 15 * 60_000
/** The heatmap's span: this week and the 52 before it. */
const weeks = 53

type Group = { bucket: number; provider: string; model: string; cwd: string; input: number; output: number; cache_read: number; cache_write: number; cost: number; calls: number }

const zero = (): UsageTotals => ({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, calls: 0 })

function add(totals: UsageTotals, group: Group): void {
  totals.tokens.input += group.input
  totals.tokens.output += group.output
  totals.tokens.cacheRead += group.cache_read
  totals.tokens.cacheWrite += group.cache_write
  totals.tokens.total += group.input + group.output + group.cache_read + group.cache_write
  totals.cost += group.cost
  totals.calls += group.calls
}

const byTokens = (a: UsageTotals, b: UsageTotals) => b.tokens.total - a.tokens.total

const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Throws a `RangeError` for a name that is not an IANA time zone. */
export function dayFormat(timeZone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  return (ms) => {
    const parts = Object.fromEntries(format.formatToParts(ms).map((part) => [part.type, part.value]))
    return `${parts.year}-${parts.month}-${parts.day}`
  }
}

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

  /** The account's calls over the 53 calendar weeks (Sunday first) that end this week in `timeZone`; `project` names a directory. */
  report(userId: string, timeZone: string, project: (cwd: string) => string, now = Date.now()): UsageReport {
    const dayOf = dayFormat(timeZone)
    const to = dayOf(now)
    const today = Date.parse(to)
    const from = isoDate(today - (new Date(today).getUTCDay() + (weeks - 1) * 7) * dayMs)
    // A day starts at most 14 hours before and 12 hours after the same date in UTC: a day of margin covers both.
    const groups = this.#db
      .query<Group, [number, string, number, number]>(
        `SELECT at / ? AS bucket, provider, model, cwd, SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cache_read,
                SUM(cache_write) AS cache_write, SUM(cost) AS cost, COUNT(*) AS calls
         FROM usage WHERE user_id = ? AND at >= ? AND at < ?
         GROUP BY bucket, provider, model, cwd`,
      )
      .all(bucketMs, userId, Date.parse(from) - dayMs, now + dayMs)
    const total = zero()
    const days = new Map<string, UsageDay>()
    const models = new Map<string, ModelUsage>()
    const projects = new Map<string, ProjectUsage>()
    const dates = new Map<number, string>()
    for (const group of groups) {
      let date = dates.get(group.bucket)
      if (date === undefined) {dates.set(group.bucket, (date = dayOf(group.bucket * bucketMs)))}
      if (date < from || date > to) {continue}
      add(total, group)
      const day = days.get(date) ?? { date, ...zero() }
      days.set(date, day)
      add(day, group)
      const modelKey = `${group.provider}/${group.model}`
      const model = models.get(modelKey) ?? { provider: group.provider, model: group.model, ...zero() }
      models.set(modelKey, model)
      add(model, group)
      const id = project(group.cwd)
      const entry = projects.get(id) ?? { project: id, ...zero() }
      projects.set(id, entry)
      add(entry, group)
    }
    return {
      timeZone,
      from,
      to,
      total,
      days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
      models: [...models.values()].sort(byTokens),
      projects: [...projects.values()].sort(byTokens),
    }
  }

  close(): void {
    if (this.#closed) {return}
    this.#closed = true
    this.#db.close()
  }
}
