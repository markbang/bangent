import type { FollowUp } from '@bangent/protocol'
import type { Database } from 'bun:sqlite'
import { Type } from 'typebox'
import type { Static } from 'typebox'
import { Value } from 'typebox/value'
import { nextDaily } from './time'

const language = Type.Enum(['zh', 'en'] as const)
const ci = { language, repo: Type.String(), pr: Type.Integer(), expires: Type.Integer() }
const head = Type.String({ pattern: '^[a-f0-9]{40}$' })
const watermark = Type.Object({ session: Type.String(), at: Type.Number(), entries: Type.Array(Type.String()) })
export type Watermark = Static<typeof watermark>
const planSchema = Type.Union([
  Type.Object({ kind: Type.Literal('reminder'), language, text: Type.String(), timeZone: Type.String() }),
  Type.Object({
    kind: Type.Literal('digest'), language, daily: Type.String(), timeZone: Type.String(),
    checked: Type.Optional(Type.Number()), cursor: Type.Optional(Type.Array(watermark)), pending: Type.Optional(Type.Array(watermark)),
    open: Type.Optional(Type.Array(Type.Object({ session: Type.String(), since: Type.Number() }))),
  }),
  Type.Object({ kind: Type.Literal('ci'), ...ci }),
  Type.Object({ kind: Type.Literal('ci_until_green'), ...ci, notified: Type.Array(head), reporting: Type.Optional(head) }),
])
export type Plan = Static<typeof planSchema>

type Row = { id: string; due: number; ready: number; delivery: string; plan: string; session_id: string; version: string; paused: number; prepared: number }
export type Job = Omit<Row, 'plan' | 'paused'> & { plan: Plan; paused: boolean }
type Delivered = (delivery: string) => boolean
export type Change = 'pause' | 'resume' | 'cancel'

export function continuous(plan: Plan) {
  return plan.kind === 'digest' || plan.kind === 'ci_until_green'
}

export function control({ id, version, paused, plan }: Job): FollowUp | undefined {
  if (plan.kind === 'digest') {return { id, version, paused, kind: plan.kind, daily: plan.daily, timeZone: plan.timeZone }}
  if (plan.kind === 'ci_until_green') {return { id, version, paused, kind: plan.kind, repo: plan.repo, pr: plan.pr, expires: plan.expires }}
}

// The worker still owns the unread receipt, but a terminal note is already final in Pi.
export function visible(job: Job, delivered: Delivered) {
  return !(job.prepared && job.plan.kind === 'ci_until_green' && !job.plan.reporting && delivered(job.delivery))
}

function afterFailure(plan: Extract<Plan, { kind: 'ci_until_green' }>, delivered: boolean) {
  const { reporting, notified, ...rest } = plan
  return { ...rest, notified: reporting && delivered ? [...notified, reporting] : notified }
}

type Digest = Extract<Plan, { kind: 'digest' }>
type Reschedule = Pick<Digest, 'daily' | 'timeZone' | 'language'>

function afterDigest(plan: Digest, delivered: boolean): Digest {
  const { pending, ...rest } = plan
  if (!pending || !delivered) {return rest}
  const cursor = new Map(plan.cursor?.map(mark => [mark.session, mark]))
  for (const mark of pending) {cursor.set(mark.session, mark)}
  const open = rest.open?.filter(window => !pending.some(mark => mark.session === window.session))
  return { ...rest, cursor: [...cursor.values()], open: open?.length ? open : undefined }
}

function decode(row: Row): Job {
  const plan: unknown = JSON.parse(row.plan)
  if (!Value.Check(planSchema, plan)) {throw new Error('Invalid follow-up schedule.')}
  return { ...row, plan, paused: !!row.paused }
}
const eligible = 'deleted_at IS NULL AND archived = 0 AND shared = 0 AND prompted = 1 AND user_id IS NOT NULL'

export class FollowUps {
  readonly #reading = new Map<string, AbortController>()

  constructor(private readonly db: Database) {}

  context(session: string) {
    return this.db.query<{ zone: string | null; admin: number }, [string]>(`SELECT time_zone AS zone,
      user_id = (SELECT user_id FROM users ORDER BY created_at, rowid LIMIT 1) AS admin
      FROM sessions WHERE session_id = ? AND ${eligible}`).get(session)
  }

  list(session: string) {
    return this.db.query<Row, [string]>('SELECT * FROM follow_ups WHERE session_id = ? ORDER BY due').all(session).map(decode)
  }

  visible(session: string, delivered: Delivered) {
    return this.list(session).filter(job => visible(job, delivered))
  }

  ongoing(owner: string, cwd?: string) {
    type Schedule = Row & { title: string; cwd: string; file: string | null }
    return this.db.query<Schedule, [string, string | null]>(`
      SELECT follow_ups.*, title, cwd, pi_session_file AS file FROM follow_ups JOIN sessions USING (session_id)
      WHERE user_id = ?1 AND user_id = (SELECT user_id FROM users ORDER BY created_at, rowid LIMIT 1)
        AND cwd IS NOT NULL AND (?2 IS NULL OR cwd = ?2) AND ${eligible}
        AND json_extract(plan, '$.kind') IN ('ci_until_green', 'digest')
      ORDER BY updated_at DESC, session_id, due, id
    `).all(owner, cwd ?? null).map(({ title, cwd, file, ...row }) => ({ title, cwd, file, job: decode(row) }))
  }

  change(session: string, id: string, version: string, action: Change | Reschedule, delivered: Delivered) {
    const changed = this.db.transaction(() => {
      const context = this.context(session)
      if (!context) {return false}
      const job = this.visible(session, delivered).find(item => item.id === id && item.version === version)
      if (!job || ('repo' in job.plan && !context.admin)) {return false}
      if (action === 'cancel') {return this.cancel(session, id)}
      const edit = typeof action === 'object'
      const pause = edit ? job.paused : action === 'pause'
      if (edit ? job.plan.kind !== 'digest' : !continuous(job.plan) || pause === job.paused) {return false}
      const now = Date.now()
      let plan = job.plan
      if (plan.kind === 'ci_until_green') {plan = afterFailure(plan, !!plan.reporting && delivered(job.delivery))}
      if (plan.kind === 'digest') {
        plan = afterDigest(plan, !!plan.pending && delivered(job.delivery))
        if (edit) {plan = { ...plan, daily: action.daily, timeZone: action.timeZone, language: action.language }}
        if (action === 'resume') {
          delete plan.checked
          delete plan.open
        }
      }
      const due = pause ? job.due : plan.kind === 'digest' ? nextDaily(now, plan.daily, plan.timeZone) : now
      // Invalidate the lease even if a pause/resume pair lands within the same millisecond.
      return this.db.query(`UPDATE follow_ups SET paused = ?, version = ?, delivery = ?, prepared = 0, plan = ?, due = ?, ready = ?
        WHERE session_id = ? AND id = ? AND version = ?`)
        .run(Number(pause), crypto.randomUUID(), crypto.randomUUID(), JSON.stringify(plan), due, due, session, id, version).changes === 1
    }).immediate()
    if (changed) {this.#reading.get(id)?.abort()}
    return changed
  }

  async read<T>(job: Job, run: (signal: AbortSignal) => Promise<T>) {
    this.#reading.get(job.id)?.abort()
    const controller = new AbortController()
    this.#reading.set(job.id, controller)
    try {return await run(controller.signal)} finally {
      if (this.#reading.get(job.id) === controller) {this.#reading.delete(job.id)}
    }
  }

  add(session: string, plan: Plan, due: number) {
    const context = this.context(session)
    if (!context || ('repo' in plan && !context.admin)) {throw new Error('Follow-up not allowed in this chat.')}
    const jobs = this.list(session)
    if (jobs.length >= 10) {throw new Error('Cancel an existing follow-up first (limit: 10 per chat).')}
    if (jobs.some(job => job.plan.kind === 'digest' && plan.kind === 'digest' || 'repo' in job.plan && 'repo' in plan && job.plan.pr === plan.pr && job.plan.repo.toLowerCase() === plan.repo.toLowerCase())) {
      throw new Error('Already scheduled in this chat. List follow-ups to see the existing schedule.')
    }
    const id = crypto.randomUUID()
    this.db.query('INSERT INTO follow_ups (id, session_id, plan, due, delivery, ready, version) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, session, JSON.stringify(plan), due, crypto.randomUUID(), due, crypto.randomUUID())
    return id
  }

  private cancel(session: string, id: string) {
    return this.db.query('DELETE FROM follow_ups WHERE session_id = ? AND id = ?').run(session, id).changes === 1
  }

  claim(now: number) {
    const row = this.db.query<Row, [number, number]>(`UPDATE follow_ups SET ready = ? WHERE id = (
      SELECT id FROM follow_ups JOIN sessions USING (session_id) WHERE paused = 0 AND ready <= ? AND ${eligible}
        AND run_started_at IS NULL AND pi_session_file IS NOT NULL ORDER BY ready LIMIT 1
    ) RETURNING *`).get(now + 60_000, now)
    return row ? decode(row) : null
  }

  current(job: Job) {
    return !!this.db.query(`SELECT 1 FROM follow_ups JOIN sessions USING (session_id)
      WHERE id = ? AND paused = 0 AND delivery = ? AND ready = ? AND ${eligible} AND run_started_at IS NULL`).get(job.id, job.delivery, job.ready)
  }

  retry(job: Job, at: number) {
    this.db.query('UPDATE follow_ups SET ready = ?, prepared = 0, plan = ? WHERE id = ? AND delivery = ? AND ready = ?')
      .run(at, JSON.stringify(job.plan), job.id, job.delivery, job.ready)
  }

  // Persist only the proposed progress. Commit it iff Pi has the corresponding delivery.
  prepare(job: Job, reporting?: string | Array<Watermark>) {
    if (job.plan.kind === 'digest' && Array.isArray(reporting)) {job.plan.pending = reporting}
    else if (job.plan.kind === 'ci_until_green') {
      if (typeof reporting === 'string') {job.plan.reporting = reporting}
      else {delete job.plan.reporting}
    } else {return}
    this.db.query('UPDATE follow_ups SET plan = ?, prepared = 1 WHERE id = ? AND delivery = ? AND ready = ?')
      .run(JSON.stringify(job.plan), job.id, job.delivery, job.ready)
  }

  complete(job: Job, now: number, publish?: () => void) {
    this.db.transaction(() => {
      if (!this.current(job)) {return}
      if (job.plan.kind === 'ci_until_green' && job.plan.reporting) {
        const next = afterFailure(job.plan, true)
        this.db.query('UPDATE follow_ups SET plan = ?, prepared = 0, ready = ?, delivery = ? WHERE id = ?')
          .run(JSON.stringify(next), Math.min(now + 120_000, next.expires), crypto.randomUUID(), job.id)
      } else if (job.plan.kind === 'digest') {
        const due = nextDaily(now, job.plan.daily, job.plan.timeZone)
        const next = afterDigest(job.plan, !!publish)
        next.checked = job.due
        this.db.query('UPDATE follow_ups SET plan = ?, prepared = 0, due = ?, ready = ?, delivery = ? WHERE id = ?')
          .run(JSON.stringify(next), due, due, crypto.randomUUID(), job.id)
      } else {
        this.cancel(job.session_id, job.id)
      }
      publish?.()
    })()
  }
}
