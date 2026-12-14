import type { Database } from 'bun:sqlite'
import { Type } from 'typebox'
import type { Static } from 'typebox'
import { Value } from 'typebox/value'
import { nextDaily } from './time'

const language = Type.Enum(['zh', 'en'] as const)
const planSchema = Type.Union([
  Type.Object({ kind: Type.Literal('reminder'), language, text: Type.String(), timeZone: Type.String() }),
  Type.Object({ kind: Type.Literal('digest'), language, daily: Type.String(), timeZone: Type.String() }),
  Type.Object({ kind: Type.Literal('ci'), language, repo: Type.String(), pr: Type.Integer(), expires: Type.Integer() }),
])
export type Plan = Static<typeof planSchema>

type Row = { id: string; due: number; delivery: string; plan: string; session_id: string }
export type Job = Omit<Row, 'plan'> & { plan: Plan }

function decode(row: Row): Job {
  const plan: unknown = JSON.parse(row.plan)
  if (!Value.Check(planSchema, plan)) {throw new Error('Invalid follow-up schedule.')}
  return { ...row, plan }
}
const eligible = 'deleted_at IS NULL AND archived = 0 AND shared = 0 AND prompted = 1 AND user_id IS NOT NULL'

export class FollowUps {
  constructor(private readonly db: Database) {}

  context(session: string) {
    return this.db.query<{ zone: string | null; admin: number }, [string]>(`SELECT time_zone AS zone,
      user_id = (SELECT user_id FROM users ORDER BY created_at, rowid LIMIT 1) AS admin
      FROM sessions WHERE session_id = ? AND ${eligible}`).get(session)
  }

  list(session: string) {
    return this.db.query<Row, [string]>('SELECT * FROM follow_ups WHERE session_id = ? ORDER BY due').all(session).map(decode)
  }

  add(session: string, plan: Plan, due: number) {
    const context = this.context(session)
    if (!context || (plan.kind === 'ci' && !context.admin)) {throw new Error('Follow-up not allowed in this chat.')}
    const jobs = this.list(session)
    if (jobs.length >= 10) {throw new Error('Cancel an existing follow-up first (limit: 10 per chat).')}
    if (jobs.some(job => job.plan.kind === 'digest' && plan.kind === 'digest' || job.plan.kind === 'ci' && plan.kind === 'ci' && job.plan.pr === plan.pr && job.plan.repo.toLowerCase() === plan.repo.toLowerCase())) {
      throw new Error('Already scheduled in this chat. List follow-ups to see the existing schedule.')
    }
    const id = crypto.randomUUID()
    this.db.query('INSERT INTO follow_ups (id, session_id, plan, due, delivery, ready) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, session, JSON.stringify(plan), due, crypto.randomUUID(), due)
    return id
  }

  cancel(session: string, id: string) {
    return this.db.query('DELETE FROM follow_ups WHERE session_id = ? AND id = ?').run(session, id).changes === 1
  }

  claim(now: number) {
    const row = this.db.query<Row, [number, number]>(`UPDATE follow_ups SET ready = ? WHERE id = (
      SELECT id FROM follow_ups JOIN sessions USING (session_id) WHERE ready <= ? AND ${eligible}
        AND run_started_at IS NULL AND pi_session_file IS NOT NULL ORDER BY ready LIMIT 1
    ) RETURNING *`).get(now + 60_000, now)
    return row ? decode(row) : null
  }

  current(job: Job) {
    return !!this.db.query(`SELECT 1 FROM follow_ups JOIN sessions USING (session_id)
      WHERE id = ? AND delivery = ? AND ${eligible} AND run_started_at IS NULL`).get(job.id, job.delivery)
  }

  retry(job: Job, at: number) {
    this.db.query('UPDATE follow_ups SET ready = ? WHERE id = ? AND delivery = ?').run(at, job.id, job.delivery)
  }

  complete(job: Job, now: number, publish: () => void) {
    this.db.transaction(() => {
      if (!this.current(job)) {return}
      if (job.plan.kind === 'digest') {
        const due = nextDaily(now, job.plan.daily, job.plan.timeZone)
        this.db.query('UPDATE follow_ups SET due = ?, ready = ?, delivery = ? WHERE id = ?').run(due, due, crypto.randomUUID(), job.id)
      } else {
        this.cancel(job.session_id, job.id)
      }
      publish()
    })()
  }
}
