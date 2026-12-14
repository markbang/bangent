import { SandboxClient } from '@bangent/sandbox'
import { expect, test } from 'bun:test'
import { checkPullRequest, isPullRequest } from '../src/follow-ups/checks'
import type { Sandbox } from '../src/pi/sandbox-tools'

type Exec = Sandbox['client']['exec']
function sandbox(exec: Exec): Sandbox {
  const client = new SandboxClient({ url: 'http://sandbox.invalid', token: '' })
  client.exec = exec
  return { client }
}
const query = (remote?: Sandbox, signal = new AbortController().signal) =>
  checkPullRequest(remote, '/work dir', 'octo-org/project.js', 42, signal)

test('runs only the fixed remote query, without session environment', async () => {
  let request: Parameters<Exec>[0] | undefined
  const remote = sandbox(async (job, { onData }) => {
    request = job
    onData(Buffer.from('[{"bucket":'))
    onData(Buffer.from('"pass"}]'))
    return { exitCode: 0 }
  })
  remote.commandEnv = () => { throw new Error('unexpected environment access') }
  expect(await query(remote)).toBe('passed')
  expect(request).toEqual({ id: expect.any(String), cwd: '/work dir', timeout: 15, command: 'gh pr checks 42 --repo octo-org/project.js --json bucket' })
})

test('rejects unsafe or invalid targets before execution', async () => {
  let calls = 0
  const remote = sandbox(async () => { calls++; return { exitCode: 0 } })
  const signal = new AbortController().signal
  expect(isPullRequest('A-1/.github', 1)).toBe(true)
  for (const repo of ['a', '/r', 'a/', 'a/b/c', '-a/r', 'a/..', 'a/r --watch', 'a/r\n', 'a/r;id', 'a/$(id)', 'a/b`id`']) {
    expect(isPullRequest(repo, 1)).toBe(false)
    expect(await checkPullRequest(remote, '/', repo, 1, signal)).toBe('unavailable')
  }
  for (const pr of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    expect(await checkPullRequest(remote, '/', 'a/b', pr, signal)).toBe('unavailable')
  }
  expect(await query(remote, AbortSignal.abort())).toBe('unavailable')
  expect(calls).toBe(0)
  expect(await query()).toBe('unavailable')
})

const cases: Array<[number | null, string, Awaited<ReturnType<typeof query>>]> = [
  [0, '[]', 'pending'],
  [1, "no checks reported on the 'feature/x' branch\n", 'pending'],
  [8, '[{"bucket":"pending"}]', 'pending'],
  [0, '[{"bucket":"pass"},{"bucket":"pending"}]', 'pending'],
  [1, '[{"bucket":"fail"},{"bucket":"pending"}]', 'pending'],
  [1, '[{"bucket":"fail"}]', 'failed'],
  [0, '[{"bucket":"cancel"}]', 'failed'],
  [0, '[{"bucket":"skipping"}]', 'pending'],
  [0, '[{"bucket":"pass"},{"bucket":"skipping"}]', 'passed'],
  [1, '[{"bucket":"pass"}]', 'unavailable'],
  [null, '[{"bucket":"pass"}]', 'unavailable'],
  [4, 'authentication required', 'unavailable'],
  [0, '[{"bucket":"pass"},{"bucket":"unknown"}]', 'unavailable'],
  [0, '[null]', 'unavailable'],
  [0, '{}', 'unavailable'],
  [0, '[', 'unavailable'],
]

test.each(cases)('exit %p with %s returns %s', async (exitCode, output, expected) => {
  expect(await query(sandbox(async (_, { onData }) => {
    onData(Buffer.from(output))
    return { exitCode }
  }))).toBe(expected)
})

test('discards errors, cancelled results and oversized output', async () => {
  expect(await query(sandbox(async () => { throw new Error('timeout:15') }))).toBe('unavailable')
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    let stopped = false
    const remote = sandbox(async (_, { onData, signal }) => {
      onData(Buffer.from('[{"bucket":"pass"}]'))
      if (cancel) {controller.abort()}
      else {onData(Buffer.alloc(64 * 1024, ' '))}
      stopped = !!signal?.aborted
      return { exitCode: 0 }
    })
    expect(await query(remote, controller.signal)).toBe('unavailable')
    expect(stopped).toBe(true)
  }
})
