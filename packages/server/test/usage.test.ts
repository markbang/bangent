import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import type { ForkPoints, SessionAnswer, SessionStats, UsageReport } from '@bangent/protocol'
import { join } from 'node:path'
import { boot, cleanup, follow, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

const servers: Array<Booted> = []

async function start(base = tempBase()): Promise<Booted> {
  const server = await boot(base)
  servers.push(server)
  return server
}

afterEach(async () => {
  for (const server of servers.splice(0)) {await server.close()}
  cleanup()
})

const report = async (server: Booted) => {
  const answer = await server.call<UsageReport>('GET', '/api/usage?tz=UTC')
  expect(answer.status).toBe(200)
  return answer.body
}

async function promptAndSettle(server: Booted, id: string, text: string) {
  await server.prompt(id, text)
  await follow(server, id, settled)
}

test('usage adds up to what Pi reports, and stays when a session is forked, cloned or deleted', async () => {
  const server = await start()
  const id = await server.session()
  await promptAndSettle(server, id, 'One.')
  await promptAndSettle(server, id, 'Two.')
  const stats = (await server.call<SessionStats>('GET', `/api/sessions/${id}/stats`)).body

  const first = await report(server)
  expect(first.total.tokens).toEqual(stats.tokens)
  expect(first.total.cost).toBeCloseTo(stats.cost)
  expect(first.total.calls).toBe(2)
  expect(first.days).toEqual([{ date: first.to, ...first.total }])
  expect(first.models.map((model) => model.calls)).toEqual([2])
  expect(first.projects).toEqual([{ project: '.', ...first.total }])

  const points = (await server.call<ForkPoints>('GET', `/api/sessions/${id}/fork-points`)).body
  const fork = (await server.call<SessionAnswer>('POST', `/api/sessions/${id}/fork`, { entryId: points.messages[1].entryId })).body.session.id
  const clone = (await server.call<SessionAnswer>('POST', `/api/sessions/${id}/clone`)).body.session.id
  for (const copy of [fork, clone]) {expect((await server.call('DELETE', `/api/sessions/${copy}`)).status).toBe(200)}
  expect((await report(server)).total).toEqual(first.total)

  expect((await server.call('DELETE', `/api/sessions/${id}`)).status).toBe(200)
  expect((await report(server)).total).toEqual(first.total)
}, 60_000)

test('sessions written before usage was recorded are read once at start', async () => {
  const base = tempBase()
  const before = await start(base)
  const id = await before.session()
  await promptAndSettle(before, id, 'Hello.')
  const recorded = (await report(before)).total
  await before.close()

  const db = new Database(join(base, 'data', 'bangent.sqlite'))
  db.run('DELETE FROM usage')
  db.run('UPDATE sessions SET usage_pending = 1')
  db.close()

  const after = await start(base)
  await after.tracked
  expect((await report(after)).total).toEqual(recorded)
  expect(after.logs).toContain('bangent: recorded the usage of 1 earlier session')
  await after.close()

  const again = await start(base)
  await again.tracked
  expect((await report(again)).total).toEqual(recorded)
  expect(again.logs.some((line) => line.includes('earlier session'))).toBe(false)
}, 60_000)

test('a time zone that is not an IANA name is refused', async () => {
  const server = await start()
  const answer = await server.call<{ error: { code: string } }>('GET', '/api/usage?tz=Mars%2FOlympus')
  expect(answer.status).toBe(400)
  expect(answer.body.error.code).toBe('invalid-query')
})
