import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore } from '../src/sessions/session-store'
import type { UsageRecord } from '../src/usage/entries'
import { UsageStore } from '../src/usage/usage-store'

const dirs: Array<string> = []
const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) {close()}
  for (const dir of dirs.splice(0)) {rmSync(dir, { recursive: true, force: true })}
})

function stores() {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-usage-'))
  dirs.push(dir)
  const path = join(dir, 'bangent.sqlite')
  const sessions = new SessionStore({ path })
  const usage = new UsageStore({ path })
  closers.push(() => sessions.close(), () => usage.close())
  const session = sessions.forOwner('owner').create({ cwd: '/work/app' })
  return { usage, session }
}

const call = (id: string, at: string, output = 10): UsageRecord => ({ id, kind: 'reply', provider: 'p', model: 'm', at: Date.parse(at), input: 100, output, cacheRead: 0, cacheWrite: 0, cost: 0.01 })

const now = Date.parse('2026-12-03T12:00:00Z')

test('a call lands on the calendar day of the reader\'s time zone', () => {
  const { usage, session } = stores()
  usage.record(session.id, session.cwd, [call('a@1', '2026-12-01T16:30:00Z'), call('b@1', '2026-12-01T18:20:00Z')])
  const days = (timeZone: string) => usage.report('owner', timeZone, () => 'app', now).days.map((day) => [day.date, day.calls])
  expect(days('UTC')).toEqual([['2026-12-01', 2]])
  expect(days('Asia/Shanghai')).toEqual([['2026-12-02', 2]])
  // UTC+5:45: 16:30Z is 22:15 the same day, 18:20Z is 00:05 the next.
  expect(days('Asia/Kathmandu')).toEqual([['2026-12-01', 1], ['2026-12-02', 1]])
})

test('the report spans the 53 weeks that end this week, Sunday first, and counts a call once', () => {
  const { usage, session } = stores()
  usage.record(session.id, session.cwd, [call('old@1', '2025-11-29T12:00:00Z'), call('first@1', '2025-11-30T12:00:00Z'), call('today@1', '2026-12-03T08:00:00Z')])
  usage.record(session.id, session.cwd, [call('today@1', '2026-12-03T08:00:00Z')])
  const report = usage.report('owner', 'UTC', () => 'app', now)
  expect(report.from).toBe('2025-11-30')
  expect(new Date(report.from).getUTCDay()).toBe(0)
  expect(report.to).toBe('2026-12-03')
  expect(report.days.map((day) => day.date)).toEqual(['2025-11-30', '2026-12-03'])
  expect(report.total).toEqual({ tokens: { input: 200, output: 20, cacheRead: 0, cacheWrite: 0, total: 220 }, cost: 0.02, calls: 2 })
  expect(report.projects).toEqual([{ project: 'app', ...report.total }])
  expect(usage.report('someone-else', 'UTC', () => 'app', now).total.calls).toBe(0)
})
