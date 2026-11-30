import { afterAll, expect, test } from 'bun:test'
import { createClient } from '@bangent/sdk'
import { paths } from '@bangent/protocol'
import { boot, cleanup, follow, put, settled, tempBase } from './helpers'
import { join } from 'node:path'

afterAll(cleanup)

test('public polls see live assistant text only while shared', async () => {
  const server = await boot(tempBase())
  const owner = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
  const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) })
  try {
    const id = await server.session()
    const poll = () => server.api.request(paths.sharedSession(id))
    expect((await poll()).status).toBe(404)
    expect((await owner.sessions.setShared(id, true)).shared).toBe(true)
    expect(await guest.shared.session(id)).toEqual({ title: 'Untitled', messages: [] })
    expect(server.pi.hosts.get(id)).toBeUndefined()
    expect((await poll()).headers.get('cache-control')).toBe('no-store')
    for (const path of [paths.session(id), paths.events(id), paths.files(id), paths.settings]) {
      expect((await server.api.request(path, { headers: { 'x-bangent-owner': server.ownerId } })).status).toBe(401)
    }
    expect((await server.api.request(paths.session(id), { method: 'PATCH', headers: { origin: 'http://localhost' }, body: '{"shared":true}' })).status).toBe(401)
    await server.prompt(id, '[[slow]]')
    let { messages } = await guest.shared.session(id)
    const deadline = Date.now() + 5000
    while (!messages[1] && Date.now() < deadline) {
      await Bun.sleep(25)
      ;({ messages } = await guest.shared.session(id))
    }
    expect(messages[0]).toEqual({ role: 'user', text: '[[slow]]' })
    expect(messages[1]?.role).toBe('assistant')
    expect(messages[1]?.text).not.toContain('w59')
    expect(messages[1]?.text).toMatch(/^w0 /)
    expect((await owner.sessions.setShared(id, false)).shared).toBeUndefined()
    expect((await poll()).status).toBe(404)
    await owner.sessions.abort(id)
    await owner.sessions.setShared(id, true)
    await owner.sessions.delete(id)
    expect((await poll()).status).toBe(404)
  } finally { await server.close() }
}, 30_000)

test('saved Pi history exposes only text, omits private fields and never starts Pi', async () => {
  const base = tempBase()
  const server = await boot(base)
  try {
    const id = await server.session()
    const from = await server.snapshot(id)
    await server.prompt(id, 'hello')
    await follow(server, id, settled, { from })
    await server.call('PATCH', paths.session(id), { shared: true, title: 'Public' })
    await server.call('PUT', paths.draft(id), { draft: 'private draft' })
    const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) })
    const poll = () => guest.shared.session(id)
    const live = await poll()
    expect(live).toEqual({ title: 'Public', messages: [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'ack: hello' }] })
    await server.pi.hosts.stop(id)
    expect(await poll()).toEqual(live)
    const file = join(base, 'mixed.jsonl')
    const records = [
      { role: 'user', content: [{ type: 'text', text: 'question\n\n[Attached file private.txt: /private/path (text/plain, 12 bytes)]' }, { type: 'image', data: 'secret' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret' }, { type: 'toolCall', arguments: { secret: true } }, { type: 'text', text: 'answer' }] },
      { role: 'toolResult', content: [{ type: 'text', text: 'secret' }] },
    ]
    put(file, [{ type: 'session', version: 3, id, cwd: base }, ...records.map((message, i) => ({ type: 'message', id: String(i), parentId: i ? String(i - 1) : null, message }))].map((line) => JSON.stringify(line)).join('\n'))
    server.store.setPiSessionFile(id, file)
    expect(await poll()).toEqual({ title: 'Public', messages: [{ role: 'user', text: 'question' }, { role: 'assistant', text: 'answer' }] })
    expect(server.pi.hosts.get(id)).toBeUndefined()
  } finally { await server.close() }
}, 30_000)
