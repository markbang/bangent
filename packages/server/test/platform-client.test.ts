import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { boot, type Booted, cleanup, follow, projectsOf, settled, tempBase } from './helpers'

let server: Booted
const ownerKey = 'test-owner-key-not-for-commands'

afterEach(async () => { await server?.close(); cleanup() })

async function tool(id: string, args: Record<string, unknown>) {
  const from = await server.snapshot(id)
  expect((await server.prompt(id, `[[bangent: ${JSON.stringify(args)}]]`)).status).toBe(200)
  const { view } = await follow(server, id, settled, { from })
  const msg = [...view.messages].reverse().find(m => m.role === 'toolResult')
  if (msg?.role !== 'toolResult' || msg.content[0]?.type !== 'text') throw new Error('No tool result')
  if (msg.isError) throw new Error(msg.content[0].text)
  return JSON.parse(msg.content[0].text)
}

test('A starts B on its chosen model, sends a second turn, and reads the same conversation as the browser', async () => {
  const base = tempBase()
  mkdirSync(join(projectsOf(base), 'project'), { recursive: true })
  server = await boot(base)
  const a = await server.session('project')
  const model = { provider: 'fake', id: 'fake-1' }
  const start = await tool(a, { action: 'session.start', model, thinking: 'off', prompt: 'First turn' })
  const b = start.session.id
  expect(b).not.toBe(a)
  expect(start.link).toBe(`/s/${b}`)
  expect(start.state.model).toEqual(model)
  expect(start.disposition).toBe('started')
  expect((await tool(a, { action: 'session.list' })).map((s: { id: string }) => s.id)).toContain(b)
  await tool(a, { action: 'session.send', sessionId: b, text: 'Second turn' })
  const snapshot = await server.snapshot(b)
  if (snapshot.view.running) await follow(server, b, settled, { from: snapshot })
  const read = await tool(a, { action: 'session.read', sessionId: b, history: 10 })
  expect(read.reply).toContain('Second turn')
  expect(read.messages).toEqual((await server.snapshot(b)).view.messages)
  expect(JSON.stringify(read.messages)).toContain('First turn')
  const [here, there] = await Promise.all([tool(a, { action: 'platform.inspect' }), tool(b, { action: 'platform.inspect' })])
  expect([here.sessionId, there.sessionId]).toEqual([a, b])
  expect([here.projectId, there.projectId]).toEqual(['project', 'project'])
  const clone = (await server.call('POST', `/api/sessions/${b}/clone`)).body.session.id
  expect((await tool(clone, { action: 'platform.inspect' })).sessionId).toBe(clone)
  await expect(tool(a, { action: 'session.start', model: { provider: 'absent', id: 'none' }, prompt: 'never sent' })).rejects.toThrow(/Chat session-.+ exists; start was not confirmed: Model not found/)
}, 60_000)

test('a configured bearer operates on ordinary sessions, without a cookie or CSRF header', async () => {
  server = await boot(tempBase(), { env: { BANGENT_API_KEY: ownerKey } })
  const request = (path: string, key: string, method = 'GET') => server.api.fetch(new Request(`http://localhost/api/${path}`, { method, headers: { authorization: `Bearer ${key}` } }))
  const response = await request('sessions', ownerKey, 'POST')
  expect(response.status).toBe(201)
  const id = (await response.json()).session.id
  const scoped = server.pi.platformAccess!.sessionKey(id)
  expect((await request(`sessions/${id}`, scoped)).status).toBe(200)
  expect((await request('sessions', scoped)).status).toBe(401)
  expect((await request(`sessions/${await server.session()}`, scoped)).status).toBe(401)
  expect((await request('sessions', 'invalid')).status).toBe(401)
  expect((await request(`sessions/${id}/trust`, ownerKey, 'POST')).status).toBe(401)
  expect(server.logs.join(' ')).not.toContain(ownerKey)
}, 30_000)
