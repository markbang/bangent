import { afterAll, expect, test } from 'bun:test'
import { applyRecord } from '@bangent/protocol'
import { ApiError, createClient } from '@bangent/sdk'
import { assistantText, boot, cleanup, tempBase } from './helpers'

afterAll(cleanup)

test('the SDK drives the real API: projects, a session, a prompt followed to its end, rename, delete', async () => {
  const server = await boot(tempBase())
  try {
    const api = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
    expect((await api.projects()).projects).toEqual([])
    const created = await api.createProject({ name: 'demo' })
    expect(created.id).toBe('demo')
    const { projects } = await api.projects()
    expect(projects.map((project) => project.id)).toEqual(['demo'])
    const session = await api.sessions.create()
    expect(session.project).toBe('demo')
    const begun = await api.attachments.begin(session.id, { filename: 'note.txt', mediaType: 'text/plain', size: 6 })
    expect(begun.upload.offset).toBe(0)
    const half = await api.attachments.append(session.id, begun.upload.id, new TextEncoder().encode('hel'), 0)
    expect(half).toEqual({ offset: 3 })
    expect((await api.attachments.uploadState(session.id, begun.upload.id)).offset).toBe(3)
    const done = await api.attachments.append(session.id, begun.upload.id, new TextEncoder().encode('lo!'), 3)
    expect(done.attachment?.id).toBe(begun.upload.id)
    const abandoned = await api.attachments.begin(session.id, { filename: 'drop.txt', mediaType: 'text/plain', size: 4 })
    await api.attachments.cancel(session.id, abandoned.upload.id)
    const snapshot = await api.sessions.get(session.id)
    expect(await api.sessions.prompt(session.id, { text: 'through the sdk' })).toEqual({ disposition: 'started' })
    let view = snapshot.view
    for await (const { record } of api.sessions.events(session.id, snapshot.cursor!)) {
      view = applyRecord(view, record)
      if (record.type === 'agent_settled') {break}
    }
    expect(assistantText(view)).toBe('ack: through the sdk')
    expect(view.resultId).toBeString()
    expect((await api.sessions.list()).sessions[0].result).toEqual({ id: view.resultId!, outcome: 'reply' })
    await api.sessions.acknowledgeResult(session.id, view.resultId!)
    expect((await api.sessions.list()).sessions[0].result).toBeUndefined()
    expect((await api.sessions.rename(session.id, 'Named')).title).toBe('Named')
    expect((await api.sessions.list()).sessions.map((entry) => [entry.title, entry.hasMessages])).toEqual([['Named', true]])
    await api.sessions.delete(session.id)
    const missing = await api.sessions.get(session.id).catch((error: unknown) => error)
    expect(missing).toBeInstanceOf(ApiError)
    expect(missing).toHaveProperty('code', 'session-not-found')
  } finally {
    await server.close()
  }
}, 30_000)
