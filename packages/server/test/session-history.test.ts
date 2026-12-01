import { afterEach, describe, expect, test } from 'bun:test'
import { formatCursor } from '@bangent/protocol'
import type { SessionHistory } from '@bangent/protocol'
import { boot, cleanup, follow, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

const servers: Array<Booted> = []

async function start(): Promise<Booted> {
  const server = await boot(tempBase())
  servers.push(server)
  return server
}

afterEach(async () => {
  for (const server of servers.splice(0)) {await server.close()}
  cleanup()
})

/** Two prompts whose replies echo them: well over one 300 KB page of transcript. */
async function longSession(server: Booted): Promise<string> {
  const id = await server.session()
  for (let at = 0; at < 2; at++) {
    await server.prompt(id, `${'x'.repeat(150_000)} [[echo]]`)
    await follow(server, id, settled, { from: await server.snapshot(id) })
  }
  return id
}

const page = (server: Booted, id: string, before: string) =>
  server.call<SessionHistory>('GET', `/api/sessions/${id}/history?before=${encodeURIComponent(before)}`)

describe('a long transcript arrives a page at a time', () => {
  test('the snapshot carries the newest page, and each older page follows its cursor', async () => {
    const server = await start()
    const id = await longSession(server)
    const snapshot = await server.snapshot(id)
    expect(snapshot.history.before).not.toBeNull()

    const pages: Array<SessionHistory> = []
    let before = snapshot.history.before
    while (before !== null) {
      const answer = await page(server, id, before)
      expect(answer.status).toBe(200)
      expect(answer.body.messages.length).toBeGreaterThan(0)
      expect(answer.body.messages[0].role).not.toBe('toolResult')
      pages.push(answer.body)
      before = answer.body.before
    }

    const all = [...pages.reverse().flatMap((page) => page.messages), ...snapshot.view.messages]
    expect(all).toHaveLength(5)
    expect(all.flatMap((message) => (message.role === 'system' ? [] : [message.role]))).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(all.some((message) => message.role === 'system')).toBe(true)
    expect(snapshot.view.messages.length).toBeLessThan(all.length)
  }, 120_000)

  test('a short transcript arrives whole', async () => {
    const server = await start()
    const id = await server.session()
    expect((await server.snapshot(id)).history.before).toBeNull()
  }, 30_000)

  test('a cursor it cannot continue is refused, and a malformed one too', async () => {
    const server = await start()
    const id = await server.session()
    expect((await server.request('GET', `/api/sessions/${id}/history`)).status).toBe(400)
    expect((await server.request('GET', `/api/sessions/${id}/history?before=nonsense`)).status).toBe(400)
    const stale = await page(server, id, formatCursor({ epoch: 'f'.repeat(32), seq: 0 }))
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: { code: 'stale-cursor' } })
  }, 30_000)
})
