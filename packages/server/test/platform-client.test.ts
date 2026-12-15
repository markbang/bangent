import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import type { ModelRef, PiStateInfo, PromptAnswer, SessionAnswer, SessionListEntry, SessionView } from '@bangent/protocol'
import { assistantText, boot, cleanup, follow, parseTestBody, projectsOf, settled, tempBase } from './helpers';
import type { Booted } from './helpers';

let server: Booted
const ownerKey = 'test-owner-key-not-for-commands'

afterEach(async () => { await server?.close(); cleanup() })

type ToolArgs =
  | { action: 'session.start'; model: ModelRef; thinking?: string; prompt: string }
  | { action: 'session.send'; sessionId: string; text: string }
  | { action: 'session.read'; sessionId: string; history: number }
  | { action: 'session.recentFiles'; sessionId?: string }
  | { action: 'session.list' | 'platform.inspect' }

type Inspection = { sessionId: string; projectId: string }

async function turn(id: string, text: string) {
  const from = await server.snapshot(id)
  expect((await server.prompt(id, text)).status).toBe(200)
  const { view } = await follow(server, id, settled, { from })
  return { ...view, messages: view.messages.slice(from.view.messages.length) }
}

async function tool<T = unknown>(id: string, args: ToolArgs) {
  const view = await turn(id, `[[bangent: ${JSON.stringify(args)}]]`)
  const msg = [...view.messages].reverse().find(m => m.role === 'toolResult')
  if (msg?.role !== 'toolResult' || msg.content[0]?.type !== 'text') {throw new Error('No tool result')}
  if (msg.isError) {throw new Error(msg.content[0].text)}
  return parseTestBody<T>(msg.content[0].text)
}

test('A starts B on its chosen model, sends a second turn, and reads the same conversation as the browser', async () => {
  const base = tempBase()
  mkdirSync(join(projectsOf(base), 'project'), { recursive: true })
  server = await boot(base)
  const a = await server.session('project')
  const model = { provider: 'fake', id: 'fake-1' }
  const start = await tool<SessionAnswer & PromptAnswer & { state: PiStateInfo; link: string }>(a, { action: 'session.start', model, thinking: 'off', prompt: 'First turn' })
  const b = start.session.id
  expect(b).not.toBe(a)
  expect(start.link).toBe(`/s/${b}`)
  expect(start.state.model).toEqual(model)
  expect(start.disposition).toBe('started')
  expect((await tool<Array<SessionListEntry>>(a, { action: 'session.list' })).map((s) => s.id)).toContain(b)
  await tool(a, { action: 'session.send', sessionId: b, text: 'Second turn' })
  const snapshot = await server.snapshot(b)
  if (snapshot.view.running) {await follow(server, b, settled, { from: snapshot })}
  const read = await tool<{ reply: string | null; messages: SessionView['messages'] }>(a, { action: 'session.read', sessionId: b, history: 10 })
  expect(read.reply).toContain('Second turn')
  expect(read.messages).toEqual((await server.snapshot(b)).view.messages)
  expect(JSON.stringify(read.messages)).toContain('First turn')
  const [here, there] = await Promise.all([tool<Inspection>(a, { action: 'platform.inspect' }), tool<Inspection>(b, { action: 'platform.inspect' })])
  expect([here.sessionId, there.sessionId]).toEqual([a, b])
  expect([here.projectId, there.projectId]).toEqual(['project', 'project'])
  const clone = (await server.call<SessionAnswer>('POST', `/api/sessions/${b}/clone`)).body.session.id
  expect((await tool<Inspection>(clone, { action: 'platform.inspect' })).sessionId).toBe(clone)
  const failedStart = await tool(a, { action: 'session.start', model: { provider: 'absent', id: 'none' }, prompt: 'never sent' }).then(() => undefined, (error: unknown) => error)
  expect(failedStart).toBeInstanceOf(Error)
  expect(failedStart instanceof Error && failedStart.message).toMatch(/Chat [0-9a-f-]{36} .+ exists; start was not confirmed: Model not found/)
}, 60_000)

test('a chat can pick up recent project files by path and source without fetching their contents', async () => {
  server = await boot(tempBase())
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const source = await server.session('Atlas')
  const from = await server.snapshot(source)
  await server.prompt(source, '[[write: drafts/周报.md|private report]]')
  await follow(server, source, settled, { from })
  const chat = await server.session('Atlas')
  const other = await server.session('Other')
  const recent = (id: string) => tool(id, { action: 'session.recentFiles' })
  expect(await recent(chat)).toEqual([{ path: 'drafts/周报.md', source: `/s/${source}` }])
  expect(await recent(other)).toEqual([])
  const denied = await tool(other, { action: 'session.recentFiles', sessionId: chat }).catch((error: unknown) => error)
  expect(denied instanceof Error && denied.message).toContain('calling Chat')
  await server.call('PATCH', `/api/sessions/${chat}`, { shared: true })
  expect(await recent(chat)).toEqual([])
  await server.call('PATCH', `/api/sessions/${source}`, { archived: true })
  expect(await recent(await server.session('Atlas'))).toEqual([])
}, 30_000)

test('after restart, picking up one of two weekly reports preserves both the decision and the edit sources', async () => {
  const base = tempBase()
  server = await boot(base)
  server.pi.projects.create('Reports')
  const original = await server.session('Reports')
  await turn(original, '[[write: 草案/周报.md|内部草案]]')
  await turn(original, '[[write: 交付/周报.md|初稿]]')
  const decision = '交付版先列风险，再写进度。'
  await turn(original, `[[echo]] ${decision}`)
  await server.close()
  server = await boot(base)

  const editor = await server.session('Reports')
  const context = assistantText(await turn(editor, '[[recall]] 上次周报的格式是怎么定的？'))
  expect(context).toContain(decision)
  expect(context).toContain(`/s/${original}`)
  const recent = (id: string) => tool<Array<{ path: string; source: string }>>(id, { action: 'session.recentFiles' })
  const files = await recent(editor)
  expect(files).toHaveLength(2)
  const delivery = files.find(file => file.path === '交付/周报.md')!
  expect(delivery.source).toBe(`/s/${original}`)
  const source = await tool<{ reply: string }>(editor, { action: 'session.read', sessionId: delivery.source.slice(3), history: 1 })
  expect(source.reply).toBe(decision)
  expect(assistantText(await turn(editor, `[[read: ${delivery.path}]]`))).toContain('初稿')
  const revision = '风险：无；进度：完成联调。'
  await turn(editor, `[[edit: ${delivery.path}|初稿|${revision}]]`)

  const reviewer = await server.session('Reports')
  const updated = await recent(reviewer)
  expect(updated).toEqual([
    { path: delivery.path, source: `/s/${editor}` },
    { path: '草案/周报.md', source: `/s/${original}` },
  ])
  for (const { path } of updated) {
    const preview = await server.request('GET', `/api/sessions/${reviewer}/preview?path=${encodeURIComponent(path)}`)
    expect(await preview.text()).toBe(path === delivery.path ? revision : '内部草案')
  }
}, 30_000)

test('a configured bearer operates on ordinary sessions, without a cookie or CSRF header', async () => {
  server = await boot(tempBase(), { env: { BANGENT_API_KEY: ownerKey } })
  const request = (path: string, key: string, method = 'GET') => server.api.fetch(new Request(`http://localhost/api/${path}`, { method, headers: { authorization: `Bearer ${key}` } }))
  const response = await request('sessions', ownerKey, 'POST')
  expect(response.status).toBe(201)
  const id = parseTestBody<SessionAnswer>(await response.text()).session.id
  const scoped = server.pi.platformAccess!.sessionKey(id)
  expect((await request(`sessions/${id}`, scoped)).status).toBe(200)
  expect((await request('sessions', scoped)).status).toBe(401)
  expect((await request(`sessions/${await server.session()}`, scoped)).status).toBe(401)
  expect((await request('sessions', 'invalid')).status).toBe(401)
  expect((await request(`sessions/${id}/trust`, ownerKey, 'POST')).status).toBe(401)
  expect(server.logs.join(' ')).not.toContain(ownerKey)
}, 30_000)
