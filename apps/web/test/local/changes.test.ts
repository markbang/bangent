import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { evidence, startFakeProvider, writeFakeAgent } from '../pi/helpers'
import { cleanup, tempBase } from '../runtime/helpers'
import { agentDirOf, boot, type Booted, readChunks, textOfChunks } from './helpers'

const fake = startFakeProvider()
const booted: Booted[] = []
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close()
  await cleanup()
})
afterAll(() => fake.stop())

async function start(base: string, provider: 'pi' | 'fake' = 'pi'): Promise<Booted> {
  if (provider === 'pi') writeFakeAgent(agentDirOf(base), fake.url)
  mkdirSync(join(base, 'workspaces'), { recursive: true })
  writeFileSync(join(base, 'workspaces', 'plan.md'), 'plan v1\n')
  const server = await boot(base, { env: { BANGENT_PROVIDER: provider } })
  booted.push(server)
  return server
}

async function changes(server: Booted, chat: string, action?: 'apply' | 'discard', body: unknown = {}) {
  const response = action === undefined ? await server.app.fetch(new Request(`http://localhost/api/sessions/${chat}/changes`)) : await server.post(`/api/sessions/${chat}/changes/${action}`, body)
  return { status: response.status, body: (await response.json()) as { changes?: { path: string; kind: string; conflict: boolean }[]; error?: { code: string; message: string; conflicts?: { path: string }[] } } }
}

const said = async (server: Booted, chat: string, text: string) => textOfChunks((await readChunks(await server.chat(chat, text))).chunks)

describe('a chat’s changes against the main folder, over HTTP', () => {
  test('a chat’s writes stay in its layer until applied; another chat that changed the same file sees a conflict, which overwrite or discard settles', async () => {
    const { base } = tempBase()
    const server = await start(base)
    const a = server.sessions.create().id
    const b = server.sessions.create().id
    await said(server, a, 'Write. [[write: plan.md|plan by a]]')
    await said(server, a, 'Write. [[write: notes/a.md|from a]]')
    await said(server, b, 'Write. [[write: plan.md|plan by b]]')

    expect(readFileSync(join(server.main, 'plan.md'), 'utf8')).toBe('plan v1\n')
    const listedA = await changes(server, a)
    expect(listedA).toEqual({ status: 200, body: { changes: [{ path: 'notes', kind: 'added', dir: true, conflict: false }, { path: 'plan.md', kind: 'modified', dir: false, conflict: false }] } } as never)

    const applied = await changes(server, a, 'apply', {})
    expect(applied).toEqual({ status: 200, body: { changes: [] } })
    expect(readFileSync(join(server.main, 'plan.md'), 'utf8')).toBe('plan by a')
    expect(readFileSync(join(server.main, 'notes/a.md'), 'utf8')).toBe('from a')
    expect(await said(server, a, 'Read. [[read: plan.md]]')).toContain('plan by a')

    const conflict = await changes(server, b, 'apply', {})
    expect(conflict.status).toBe(409)
    expect(conflict.body.error?.code).toBe('layer-conflict')
    expect(conflict.body.error?.conflicts?.map((c) => c.path)).toEqual(['plan.md'])
    expect(readFileSync(join(server.main, 'plan.md'), 'utf8')).toBe('plan by a')
    expect(await said(server, b, 'Read. [[read: notes/a.md]]')).toContain('from a')

    const kept = await changes(server, b, 'apply', { paths: ['plan.md'], overwrite: true })
    expect(kept).toEqual({ status: 200, body: { changes: [] } })
    expect(readFileSync(join(server.main, 'plan.md'), 'utf8')).toBe('plan by b')

    await said(server, a, 'Write. [[write: plan.md|plan by a again]]')
    writeFileSync(join(server.main, 'plan.md'), 'edited by hand\n')
    expect((await changes(server, a)).body.changes).toEqual([{ path: 'plan.md', kind: 'modified', dir: false, conflict: true }] as never)
    expect(await changes(server, a, 'discard', { paths: ['plan.md'] })).toEqual({ status: 200, body: { changes: [] } })
    expect(await said(server, a, 'Read. [[read: plan.md]]')).toContain('edited by hand')
    evidence('http-changes', { listedA: listedA.body, conflict: conflict.body, main: readFileSync(join(server.main, 'plan.md'), 'utf8') })
  }, 90_000)

  test('a request the server cannot act on says why: an unknown change, a bad body, an unknown session; a server without layers lists none and applies nothing', async () => {
    const { base } = tempBase()
    const server = await start(base)
    const chat = server.sessions.create().id
    await said(server, chat, 'Write. [[write: x.txt|x]]')
    expect(await changes(server, chat, 'apply', { paths: ['y.txt'] })).toMatchObject({ status: 400, body: { error: { code: 'unknown-change' } } })
    expect(await changes(server, chat, 'apply', { paths: 'x.txt' })).toMatchObject({ status: 400, body: { error: { code: 'invalid-changes' } } })
    expect(await changes(server, chat, 'discard', { overwrite: true })).toMatchObject({ status: 400, body: { error: { code: 'invalid-changes' } } })
    expect(await changes(server, 'session-nope')).toMatchObject({ status: 404, body: { error: { code: 'session-not-found' } } })
    expect(existsSync(join(server.main, 'x.txt'))).toBe(false)

    const { base: fakeBase } = tempBase()
    const plain = await start(fakeBase, 'fake')
    const plainChat = plain.sessions.create().id
    expect(await changes(plain, plainChat)).toEqual({ status: 200, body: { changes: [] } })
    expect(await changes(plain, plainChat, 'apply', {})).toMatchObject({ status: 503, body: { error: { code: 'unavailable' } } })
  }, 60_000)
})
