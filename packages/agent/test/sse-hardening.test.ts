import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentApp } from '../src/app'
import { AttachmentStore } from '../src/attachments/attachment-store'
import { startPiService } from '../src/service'
import { SessionStore } from '../src/sessions/session-store'
import { UsageStore } from '../src/usage/usage-store'

const dirs: Array<string> = []
const closers: Array<() => void | Promise<void>> = []

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {await close()}
  for (const dir of dirs.splice(0)) {rmSync(dir, { recursive: true, force: true })}
})

async function setupAgent({
  sseQueueLimit = 1000,
  heartbeatMs = 15_000,
  env = {},
  npmTimeoutMs,
}: { sseQueueLimit?: number; heartbeatMs?: number; env?: Record<string, string>; npmTimeoutMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-agent-hardening-'))
  dirs.push(dir)
  const dataDir = join(dir, 'data')
  const dbPath = join(dataDir, 'bangent.sqlite')
  const projectsDir = join(dir, 'projects')
  const agentDir = join(dir, 'agent')
  const pi = await startPiService({
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(dir, 'home'), BANGENT_WORKSPACE_ROOT: projectsDir, ...env },
    cwd: dir,
    home: join(dir, 'home'),
    dataDir,
    databasePath: dbPath,
    agentDir,
    ...(npmTimeoutMs !== undefined && { npmTimeoutMs }),
    log: () => {},
  })
  const sessions = new SessionStore({ path: dbPath })
  const attachments = new AttachmentStore({ path: dbPath, root: join(dataDir, 'attachments') })
  const usage = new UsageStore({ path: dbPath })
  closers.push(() => sessions.close(), () => attachments.close(), () => usage.close(), () => pi.close())

  const owner = 'owner-1'
  const row = sessions.forOwner(owner).create({ cwd: pi.projects.root })
  const authorization = 'Bearer test-agent-secret'
  const app = createAgentApp({ authorization, pi, sessions, attachments, usage, heartbeatMs, sseQueueLimit })
  const headers = { authorization, 'x-bangent-owner': owner }
  return { dir, app, headers, row, pi }
}

function errorMessageOf(body: unknown) {
  if (!body || typeof body !== 'object' || !('error' in body) || !body.error || typeof body.error !== 'object') {
    throw new Error(`Expected ApiErrorBody, got ${JSON.stringify(body)}`)
  }
  const err = body.error
  if (!('code' in err) || typeof err.code !== 'string' || !('message' in err) || typeof err.message !== 'string') {
    throw new Error(`Expected ApiErrorBody.error, got ${JSON.stringify(err)}`)
  }
  return { code: err.code, message: err.message }
}

describe('SSE stream and extension API hardening', () => {
  test('emits bangent_reset and closes stream when per-connection queue overflows', async () => {
    const { app, headers, row } = await setupAgent({ sseQueueLimit: 3 })
    const snapRes = await app.fetch(new Request(`http://agent/api/sessions/${row.id}`, { headers }))
    const snapshot: unknown = await snapRes.json()
    if (!snapshot || typeof snapshot !== 'object' || !('cursor' in snapshot) || typeof snapshot.cursor !== 'string') {
      throw new Error('Expected session snapshot with cursor')
    }
    const { cursor } = snapshot

    // Open SSE stream without reading while Pi streams 60 deltas via [[slow]].
    const eventsRes = await app.fetch(
      new Request(`http://agent/api/sessions/${row.id}/events?cursor=${encodeURIComponent(cursor)}`, { headers }),
    )
    expect(eventsRes.status).toBe(200)

    const promptRes = await app.fetch(
      new Request(`http://agent/api/sessions/${row.id}/prompt`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ text: '[[slow]]' }),
      }),
    )
    expect(promptRes.status).toBe(200)

    // Wait long enough for >3 events to enqueue while consumer is stalled, then stop Pi and read the stream.
    await Bun.sleep(900)
    await app.fetch(new Request(`http://agent/api/sessions/${row.id}/abort`, { method: 'POST', headers }))
    const text = await eventsRes.text()
    expect(text).toContain('"type":"bangent_reset"')
  }, 15_000)

  test('cleans up session and session-list SSE streams when clients disconnect during heartbeats', async () => {
    const { app, headers, row } = await setupAgent({ heartbeatMs: 25 })
    const snapRes = await app.fetch(new Request(`http://agent/api/sessions/${row.id}`, { headers }))
    const snapshot: unknown = await snapRes.json()
    if (!snapshot || typeof snapshot !== 'object' || !('cursor' in snapshot) || typeof snapshot.cursor !== 'string') {
      throw new Error('Expected session snapshot with cursor')
    }
    const abort = new AbortController()
    const response = await app.fetch(
      new Request(`http://agent/api/sessions/${row.id}/events?cursor=${encodeURIComponent(snapshot.cursor)}`, { headers, signal: abort.signal }),
    )
    const reader = response.body?.getReader()
    if (!reader) {throw new Error('Expected session SSE body')}
    await Bun.sleep(80)
    abort.abort()
    await reader.cancel().catch(() => {})
    await Bun.sleep(80)

    const listAbort = new AbortController()
    const listResponse = await app.fetch(
      new Request('http://agent/api/sessions', {
        headers: { ...headers, accept: 'text/event-stream' },
        signal: listAbort.signal,
      }),
    )
    expect(listResponse.status).toBe(200)
    const listReader = listResponse.body?.getReader()
    if (!listReader) {throw new Error('Expected session list SSE body')}
    const first = await listReader.read()
    expect(first.done).toBe(false)
    expect(new TextDecoder().decode(first.value)).toContain('"type":"ready"')
    await Bun.sleep(80)
    listAbort.abort()
    await listReader.cancel().catch(() => {})
    await Bun.sleep(80)
  }, 15_000)

  test('POST /api/settings/extensions returns sanitized stderr summary on failure and handles timeouts', async () => {
    const binDir = mkdtempSync(join(tmpdir(), 'bangent-fake-npm-bin-'))
    dirs.push(binDir)
    mkdirSync(binDir, { recursive: true })
    const fakeNpm = join(binDir, 'npm')
    writeFileSync(
      fakeNpm,
      `#!/usr/bin/env bash
if [[ "$*" == *"hang-ext"* ]]; then
  echo "npm error waiting on slow mirror" >&2
  sleep 30
  exit 1
fi
echo "npm error code E404" >&2
echo "npm error 404 Not Found - fake-missing-ext" >&2
exit 1
`,
      'utf8',
    )
    chmodSync(fakeNpm, 0o755)

    const { app, headers } = await setupAgent({
      env: { PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}` },
      npmTimeoutMs: 250,
    })

    const failedRes = await app.fetch(
      new Request('http://agent/api/settings/extensions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'fake-missing-ext' }),
      }),
    )
    expect(failedRes.status).toBe(409)
    const failedBody: unknown = await failedRes.json()
    const failedErr = errorMessageOf(failedBody)
    expect(failedErr.code).toBe('invalid-settings-file')
    expect(failedErr.message).toContain('404 Not Found - fake-missing-ext')

    const timedOutRes = await app.fetch(
      new Request('http://agent/api/settings/extensions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'hang-ext' }),
      }),
    )
    expect(timedOutRes.status).toBe(409)
    const timedOutErr = errorMessageOf(await timedOutRes.json())
    expect(timedOutErr.code).toBe('invalid-settings-file')
    expect(timedOutErr.message).toContain('timed out')
    expect(timedOutErr.message).toContain('waiting on slow mirror')
  }, 15_000)
})
