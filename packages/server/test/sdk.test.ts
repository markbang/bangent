import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApiError, csrfCookie, csrfHeader, createClient, defaultModel, paths } from '@bangent/sdk'
import { createChatApp } from '../src/app'
import { AttachmentStore } from '../src/attachments/attachment-store'
import { AuthService } from '../src/auth/auth'
import { createFakePiProvider } from '../src/chat/fake-pi'
import { RunStore } from '../src/chat/run-store'
import { SessionStore } from '../src/sessions/session-store'
import { signedIn, testOwner } from './auth/helpers'

const origin = 'http://localhost'
const closers: (() => void)[] = []
const dirs: string[] = []

afterEach(() => {
  for (const close of closers.splice(0).reverse()) close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-sdk-'))
  dirs.push(dir)
  return dir
}

/** One database for every store, as the server has. */
function app(auth: AuthService) {
  const dir = tempDir()
  const path = join(dir, 'bangent.sqlite')
  const store = new RunStore({ path })
  const sessions = new SessionStore({ path })
  const attachments = new AttachmentStore({ path, root: join(dir, 'attachments') })
  closers.push(() => store.close(), () => sessions.close(), () => attachments.close())
  writeFileSync(join(dir, 'README.md'), 'hello\n')
  return createChatApp({ auth, provider: createFakePiProvider({ delayMs: 1 }), store, sessions, attachments, filesRoot: dir })
}

/** What a browser does for the SDK: keeps the cookies the server sets, sends this origin and, on a state change, the CSRF header. */
function browser(handler: { fetch(request: Request): Response | Promise<Response> }) {
  const jar = new Map<string, string>()
  return async (input: string, init: RequestInit): Promise<Response> => {
    const headers = new Headers(init.headers)
    headers.set('origin', origin)
    if (jar.size > 0) headers.set('cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '))
    const csrf = jar.get(csrfCookie)
    if (csrf !== undefined && init.method !== undefined && init.method !== 'GET') headers.set(csrfHeader, csrf)
    const response = await handler.fetch(new Request(input, { ...init, headers }))
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair!.indexOf('=')
      jar.set(pair!.slice(0, at), pair!.slice(at + 1))
    }
    return response
  }
}

describe('the SDK against the server', () => {
  test('a fresh server: state, then setup makes the admin and signs it in; a second setup is refused with the server code', async () => {
    const auth = new AuthService({ path: ':memory:' })
    closers.push(() => auth.close())
    const client = createClient({ baseUrl: origin, fetch: browser(app(auth)) })
    expect(await client.health()).toEqual({ ok: true })
    expect(await client.auth.state()).toEqual({ setupRequired: true })
    await expect(client.sessions.list()).rejects.toMatchObject({ status: 401, code: 'unauthorized' })
    expect(await client.auth.setup({ email: 'Admin@Example.test', password: 'a long password' })).toEqual({ user: { email: 'admin@example.test' } })
    expect(await client.auth.me()).toEqual({ user: { email: 'admin@example.test' } })
    expect(await client.sessions.list()).toEqual([])
    const refused = await client.auth.setup({ email: 'late@example.test', password: 'a long password' }).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(ApiError)
    expect(refused).toMatchObject({ status: 409, code: 'setup-complete', message: 'This server already has its account. Sign in instead.' })
    await client.auth.logout()
    await expect(client.auth.me()).rejects.toMatchObject({ status: 401 })
    expect(await client.auth.login({ email: 'admin@example.test', password: 'a long password' })).toEqual({ user: { email: 'admin@example.test' } })
  })

  test('sessions, attachments, changes, files and run errors round-trip through the typed client', async () => {
    const owner = await testOwner()
    closers.push(() => owner.auth.close())
    const signed = signedIn(app(owner.auth), owner.session)
    const client = createClient({ baseUrl: origin, fetch: (input, init) => signed.fetch(new Request(input, init)) })

    const created = await client.sessions.create({ title: 'Plan' })
    expect(created).toEqual({ id: expect.any(String), title: 'Plan' })
    expect(await client.sessions.list()).toEqual([{ ...created, hasMessages: false }])
    const saved = await client.sessions.save(created.id, { messages: [], draft: 'half a thought', model: defaultModel })
    expect(saved).toMatchObject({ session: created, draft: 'half a thought', model: defaultModel })
    expect(await client.sessions.rename(created.id, 'Renamed')).toEqual({ id: created.id, title: 'Renamed' })
    expect((await client.sessions.get(created.id)).session.title).toBe('Renamed')

    const attachment = await client.attachments.upload(created.id, new Blob(['note'], { type: 'text/plain' }), 'note.txt')
    expect(attachment).toEqual({ id: expect.any(String), filename: 'note.txt', mediaType: expect.stringContaining('text/plain'), size: 4, url: paths.attachment(created.id, attachment.id) })

    expect(await client.changes.list(created.id)).toEqual([])
    expect(await client.files.search('read')).toEqual(['README.md'])
    await expect(client.chat.stop('run-missing')).rejects.toMatchObject({ status: 404, code: 'run-not-found' })
    await expect(client.config()).rejects.toMatchObject({ status: 503, code: 'unavailable' })

    await client.sessions.delete(created.id)
    await expect(client.sessions.get(created.id)).rejects.toMatchObject({ status: 404, code: 'session-not-found', message: `No session ${created.id}.` })
  })

  test('an answer without an error body still names its status', async () => {
    const client = createClient({ baseUrl: origin, fetch: async () => new Response('gateway down', { status: 502 }) })
    await expect(client.sessions.list()).rejects.toMatchObject({ status: 502, code: 'unknown', message: 'GET /api/sessions failed with 502.', body: undefined })
  })
})
