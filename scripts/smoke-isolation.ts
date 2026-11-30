/** Exercise the three service entry points over HTTP, without Docker or model credentials. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  assert.equal((await fetch(`${agent}/api/config`, { headers: { 'x-bangent-owner': 'unverified' } })).status, 401)
  let cookie = '', csrf = ''
  const client = createClient({ baseUrl: api, fetch: async (url, init) => {
    const headers = new Headers(init.headers)
    headers.set('origin', api); headers.set('cookie', cookie); headers.set('x-csrf-token', csrf)
    const r = await fetch(url, { ...init, headers })
    const pairs = r.headers.getSetCookie().map((line) => line.split(';')[0])
    if (pairs.length) {
      const csrfCookie = pairs.find((s) => s.startsWith('bangent_csrf='))
      assert(csrfCookie, 'missing CSRF cookie')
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
    assert(cursor !== null, 'missing session cursor')
    return client.sessions.events(id, cursor, { signal: AbortSignal.timeout(20_000) })
  }
  const deltas: Array<string> = []
  for await (const frame of events()) {
    if (frame.record.type !== 'message_update' || frame.record.assistantMessageEvent.type !== 'text_delta') {continue}
    deltas.push(frame.record.assistantMessageEvent.delta)
    assert(frame.cursor !== undefined, 'missing text delta cursor')
    cursor = frame.cursor
    await stop(server)
    break
  }
  assert(!processes.has(server), 'did not receive output before stopping server')
  server = startApi()
  await ready(`${api}/api/health`)
  let settled = false
  for await (const { record } of events()) {
    assert.notEqual(record.type, 'bangent_reset', 'reconnected to another Pi epoch')
    if (record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta') {deltas.push(record.assistantMessageEvent.delta)}
    if (record.type === 'agent_settled') { settled = true; break }
  }
  assert(settled)
  const { view } = await client.sessions.get(id)
  const text = view.messages.filter((m) => m.role === 'assistant').flatMap((m) => m.content.flatMap((b) => b.type === 'text' ? b.text : [])).join('')
  const expected = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ')
  assert.equal(deltas.join('').trim(), expected)
  assert.equal(text.trim(), expected)
  process.stdout.write('PASS: original cursor replayed to completion across API restart; all 60 deltas arrived once.\n')
  await stop(worker)
  await client.auth.login(credentials)
  assert.equal((await client.auth.me()).user.email, credentials.email)
  await assert.rejects(client.sessions.get(id), { status: 503, code: 'pi-unavailable' })
  assert((await client.health()).ok)
  process.stdout.write('PASS: agent offline; sign-in, account and health work; chat returns 503.\n')
} finally {
  await Promise.all([...processes].map(stop))
  rmSync(root, { recursive: true, force: true })
}
