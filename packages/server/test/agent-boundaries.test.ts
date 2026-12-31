import { afterEach, expect, test } from 'bun:test'
import type { ApiErrorBody } from '@bangent/protocol'
import { chmodSync } from 'node:fs'
import { boot, cleanup, frames, put, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted

afterEach(async () => {
  await server?.close()
  cleanup()
})

async function subscribe(id: string, signal?: AbortSignal) {
  const { cursor } = await server.snapshot(id)
  if (!cursor) {throw new Error('Expected a live session cursor')}
  return server.events(id, cursor, signal)
}

test('a stalled subscriber receives a reset and EOF without interrupting the run', async () => {
  server = await boot(tempBase(), { sseQueueLimit: 3 })
  const id = await server.session()
  const stalled = await subscribe(id)
  expect(stalled.status).toBe(200)
  expect((await server.prompt(id, '[[echo]] finished')).status).toBe(200)
  // Leave the reader stalled until Pi has produced the full turn.
  const deadline = performance.now() + 10_000
  while (!(await server.snapshot(id)).view.resultId) {
    if (performance.now() > deadline) {throw new Error('No result while the subscriber was stalled')}
    await Bun.sleep(25)
  }
  const records = []
  for await (const { record } of frames(stalled)) {records.push(record.type)}
  expect(records.at(-1)).toBe('bangent_reset')
}, 15_000)

async function heartbeat(open: (signal: AbortSignal) => Promise<Response>) {
  const abort = new AbortController()
  const response = await open(abort.signal)
  expect(response.status).toBe(200)
  if (!response.body) {throw new Error('Missing event stream')}
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  try {
    let text = ''
    while (!text.includes(': ping\n\n')) {
      const { value, done } = await reader.read()
      if (done) {throw new Error('Disconnected before heartbeat')}
      text += value
    }
    return text
  } finally {
    abort.abort()
    await reader.cancel()
  }
}

test('session and list subscriptions receive heartbeats and can disconnect while idle', async () => {
  server = await boot(tempBase())
  const id = await server.session()
  const [, ready] = await Promise.all([
    heartbeat(signal => subscribe(id, signal)),
    heartbeat(signal => server.app.fetch(new Request('http://localhost/api/sessions', { headers: { accept: 'text/event-stream' }, signal }))),
  ])
  expect(ready).toContain('"type":"ready"')
}, 15_000)

test('extension installation redacts registry errors and terminates a stalled npm process', async () => {
  const base = tempBase()
  const npm = `${base}/npm`
  put(npm, `#!/bin/sh
case "$*" in *hang-ext*)
  echo $$ > "$0.pid"
  echo 'npm error waiting on slow mirror' >&2
  sleep 30
  exit 1
esac
printf '\\033[33mnpm error code E404\\033[0m\\n' >&2
echo 'npm error 404 Not Found - GET https://user:supersecret@registry.example.test/missing - Bearer tok_secret_123 npm_abcdef123456' >&2
echo 'npm warn deprecated old@1.0.0' >&2
echo 'npm notice New minor version available' >&2
echo 'npm error A complete log of this run can be found in: /tmp/npm.log' >&2
exit 1
`)
  chmodSync(npm, 0o755)
  server = await boot(base, { env: { PATH: `${base}:${process.env.PATH}`, BANGENT_NPM_TIMEOUT_MS: '500' } })
  const install = async (name: string) => {
    const { status, body } = await server.call<ApiErrorBody>('POST', '/api/settings/extensions', { name })
    expect(status).toBe(409)
    expect(body.error.code).toBe('invalid-settings-file')
    return body.error.message
  }
  const message = await install('fake-missing-ext')
  expect(message).toContain('npm install failed: code E404; 404 Not Found - GET https://***@registry.example.test/missing - Bearer ***')
  expect(message).not.toMatch(/supersecret|tok_secret_123|npm_abcdef123456|complete log|npm notice|npm warn/)
  expect(message).not.toContain('\u001b[')
  const started = performance.now()
  expect(await install('hang-ext')).toContain('npm install timed out after 1s: waiting on slow mirror')
  expect(performance.now() - started).toBeLessThan(3000)
  const pid = Number(await Bun.file(`${npm}.pid`).text())
  expect(Number.isSafeInteger(pid) && pid > 0).toBe(true)
  expect(() => process.kill(pid, 0)).toThrow()
}, 15_000)
