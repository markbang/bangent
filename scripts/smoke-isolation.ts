/** Exercise the three service entry points over HTTP, without Docker or model credentials. */
import { expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loginGenerationHeader } from '../packages/protocol/src'
import { createClient } from '../packages/sdk/src/client'

const root = mkdtempSync(join(tmpdir(), 'bangent-isolation-'))
const sockets = Array.from({ length: 3 }, () => Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() }))
const [api, agent, sandbox] = sockets.map((s) => s.url.origin)
await Promise.all(sockets.map((s) => s.stop(true)))
const processes = new Set<Bun.Subprocess>()
const start = (service: string, env: Record<string, string>) => {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, `../packages/${service}/src/serve.ts`)], {
    cwd: root, env: { HOME: root, PATH: process.env.PATH, ...env }, stdout: 'inherit', stderr: 'inherit',
  })
  processes.add(proc)
  return proc
}
const stop = async (proc: Bun.Subprocess) => { proc.kill(); await proc.exited; processes.delete(proc) }
const required = <T>(value: T | null | undefined, message: string): T => {
  if (value === null || value === undefined) {throw new Error(message)}
  return value
}
async function ready(url: string) {
  for (let i = 0; i < 150; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) {return}
    await Bun.sleep(100)
  }
  throw new Error(`Service did not start: ${url}`)
}
const shared = { BANGENT_AGENT_TOKEN: crypto.randomUUID(), BANGENT_DB: join(root, 'data/bangent.sqlite') }
const startApi = () => start('server', { ...shared, BANGENT_AGENT_URL: agent, BANGENT_API_PORT: new URL(api).port })
const sandboxToken = crypto.randomUUID()
try {
  start('sandbox', { BANGENT_SANDBOX_PORT: new URL(sandbox).port, BANGENT_SANDBOX_HOST: '127.0.0.1', BANGENT_SANDBOX_TOKEN: sandboxToken })
  const worker = start('agent', { ...shared, BANGENT_AGENT_PORT: new URL(agent).port, BANGENT_BASE_URL: api, BANGENT_SANDBOX_URL: sandbox, BANGENT_SANDBOX_TOKEN: sandboxToken,
    BANGENT_PROVIDER: 'fake', BANGENT_WORKSPACE_ROOT: join(root, 'workspace'), BANGENT_ATTACHMENTS_ROOT: join(root, 'attachments') })
  let server = startApi()
  await Promise.all([ready(`${api}/api/health`), ready(`${agent}/health`), ready(`${sandbox}/health`)])
  expect((await fetch(`${agent}/api/config`, { headers: { 'x-bangent-owner': 'unverified' } })).status, 'owner header alone must not authorize').toBe(401)
  let cookie = '', csrf = '', generation = ''
  const client = createClient({ baseUrl: api, fetch: async (url, init) => {
    const headers = new Headers(init.headers)
    headers.set('origin', api); headers.set('cookie', cookie); headers.set('x-csrf-token', csrf)
    if (generation) {headers.set(loginGenerationHeader, generation)}
    const r = await fetch(url, { ...init, headers })
    const pairs = r.headers.getSetCookie().map((line) => line.split(';')[0])
    if (pairs.length) {
      const csrfCookie = required(pairs.find((s) => s.startsWith('bangent_csrf=')), 'missing CSRF cookie')
      generation = required(r.headers.get(loginGenerationHeader), 'missing login generation')
      cookie = pairs.join('; ')
      csrf = csrfCookie.slice('bangent_csrf='.length)
    }
    return r
  } })
  const credentials = { email: 'isolation@example.test', password: crypto.randomUUID() }
  await client.auth.setup(credentials)
  const { id } = await client.sessions.create()
  let { cursor } = await client.sessions.get(id)
  await client.sessions.prompt(id, { text: '[[slow]]' })
  const events = () => {
    return client.sessions.events(id, required(cursor, 'missing session cursor'), { signal: AbortSignal.timeout(20_000) })
  }
  const deltas: Array<string> = []
  for await (const frame of events()) {
    if (frame.record.type !== 'message_update' || frame.record.assistantMessageEvent.type !== 'text_delta') {continue}
    deltas.push(frame.record.assistantMessageEvent.delta)
    cursor = required(frame.cursor, 'missing text delta cursor')
    await stop(server)
    break
  }
  expect(processes.has(server), 'did not receive output before stopping server').toBe(false)
  server = startApi()
  await ready(`${api}/api/health`)
  let settled = false
  for await (const { record } of events()) {
    expect(record.type, 'reconnected to another Pi epoch').not.toBe('bangent_reset')
    if (record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta') {deltas.push(record.assistantMessageEvent.delta)}
    if (record.type === 'agent_settled') { settled = true; break }
  }
  expect(settled).toBe(true)
  const { view } = await client.sessions.get(id)
  const text = view.messages.filter((m) => m.role === 'assistant').flatMap((m) => m.content.flatMap((b) => b.type === 'text' ? b.text : [])).join('')
  const expected = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ')
  expect(deltas.join('').trim()).toBe(expected)
  expect(text.trim()).toBe(expected)
  process.stdout.write('PASS: original cursor replayed to completion across API restart; all 60 deltas arrived once.\n')
  await stop(worker)
  await client.auth.login(credentials)
  expect((await client.auth.me()).user.email).toBe(credentials.email)
  const offline = await client.sessions.get(id).catch((error: unknown) => error)
  expect(offline).toMatchObject({ status: 503, code: 'pi-unavailable' })
  expect((await client.health()).ok).toBe(true)
  process.stdout.write('PASS: agent offline; sign-in, account and health work; chat returns 503.\n')
} finally {
  await Promise.all([...processes].map(stop))
  rmSync(root, { recursive: true, force: true })
}
