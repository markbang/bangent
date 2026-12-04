import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionView } from '@bangent/protocol'
import { sandboxPaths } from '@bangent/sandbox'
import { createSandboxService } from '@bangent/sandbox/service'
import { assistantText, boot, cleanup, follow, parseTestBody, projectsOf, settled, tempBase } from './helpers';
import type { Booted } from './helpers';

const token = 'test-sandbox-token-0123456789'
const servers: Array<Booted> = []
const services: Array<ReturnType<typeof createSandboxService>> = []
const extraFiles: Array<string> = []

afterEach(async () => {
  for (const server of servers.splice(0)) {await server.close()}
  for (const service of services.splice(0)) {await service.close()}
  for (const file of extraFiles.splice(0)) {rmSync(file, { recursive: true, force: true })}
  cleanup()
})

/**
 * A server whose tools act in a sandbox service. Both share this machine's filesystem here, so what shows that a tool went to
 * the sandbox is the request it made there; what shows it stayed is that it made none.
 */
async function withSandbox(options: Parameters<typeof boot>[1] = {}) {
  const service = createSandboxService({ token, env: { PATH: process.env.PATH, HOME: process.env.HOME } })
  services.push(service)
  const calls: Array<string> = []
  const server = await boot(tempBase(), {
    ...options,
    env: { BANGENT_SANDBOX_URL: 'http://sandbox.test', BANGENT_SANDBOX_TOKEN: token, ...options.env },
    sandboxFetch: (request) => {
      calls.push(new URL(request.url).pathname)
      return service.fetch(request)
    },
  })
  servers.push(server)
  return { server, calls }
}

const toolErrors = (view: SessionView) =>
  view.messages.flatMap((message) => (message.role === 'toolResult' && message.isError ? message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])) : []))

describe('with a sandbox, Pi thinks in the server and its tools act in the sandbox', () => {
  test("the agent's commands and files go to the sandbox, and the start says where tools act", async () => {
    const { server, calls } = await withSandbox()
    expect(server.logs.join('\n')).toContain('tools act in the sandbox at http://sandbox.test')
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    await server.prompt(id, "Make it. [[bash: printf 'from the sandbox' > made.txt && echo done]]")
    const { view } = await follow(server, id, settled, { from: snapshot })
    expect(assistantText(view)).toContain('Tool said: done')
    expect(readFileSync(join(projectsOf(server.base), 'made.txt'), 'utf8')).toBe('from the sandbox')
    expect(calls).toContain(sandboxPaths.exec)

    const before = calls.length
    await server.prompt(id, 'Write it. [[write: notes.md|alpha line]]')
    await follow(server, id, settled)
    expect(readFileSync(join(projectsOf(server.base), 'notes.md'), 'utf8')).toBe('alpha line')
    expect(calls.slice(before)).toContain(sandboxPaths.fs)
  }, 30_000)

  test('bash and ! receive their own Chat identity and a scoped key, even with concurrent commands', async () => {
    const { server } = await withSandbox({ env: { BANGENT_BASE_URL: 'http://platform.test', BANGENT_API_KEY: 'test-platform-owner-key' } })
    const [a, b] = await Promise.all([server.session(), server.session()])
    const [fromA, fromB] = await Promise.all([server.snapshot(a), server.snapshot(b)])
    const command = `printf '%s/%s/%s' "$BANGENT_BASE_URL" "$BANGENT_SESSION_ID" "$BANGENT_PROJECT_ID"; test -n "$BANGENT_API_KEY" && test "$BANGENT_API_KEY" != test-platform-owner-key && printf ':scoped'`
    await Promise.all([server.prompt(a, `[[bash: ${command}]]`), server.call('POST', `/api/sessions/${b}/bash`, { command })])
    const [resultA] = await Promise.all([follow(server, a, settled, { from: fromA }), follow(server, b, (_, r) => r.type === 'bangent_bash' && r.done, { from: fromB })])
    expect(assistantText(resultA.view)).toContain(`http://platform.test/${a}/.:scoped`)
    const bash = (await server.snapshot(b)).view.messages.find(m => m.role === 'bashExecution')
    expect(bash?.role === 'bashExecution' && bash.output).toContain(`http://platform.test/${b}/.:scoped`)
  }, 30_000)

  test('a ! command runs in the sandbox too', async () => {
    const { server, calls } = await withSandbox()
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    expect((await server.call('POST', `/api/sessions/${id}/bash`, { command: 'echo bang-in-sandbox' })).status).toBe(202)
    const { view } = await follow(server, id, (_view, record) => record.type === 'bangent_bash' && record.done, { from: snapshot })
    expect(calls).toContain(sandboxPaths.exec)
    const ran = (await server.snapshot(id)).view.messages.find((message) => message.role === 'bashExecution')
    expect(ran && ran.role === 'bashExecution' && ran.output).toContain('bang-in-sandbox')
    expect(view.bash).toBeNull()
  }, 30_000)

  test('the platform project is a project like any other: its commands and files go to the sandbox', async () => {
    const { server, calls } = await withSandbox({ agentDir: null })
    const platform = join(projectsOf(server.base), 'platform')
    const id = await server.session('platform')
    const snapshot = await server.snapshot(id)
    await server.prompt(id, "Make it. [[bash: printf 'from the sandbox' > made.txt && echo done]]")
    const { view } = await follow(server, id, settled, { from: snapshot })
    expect(assistantText(view)).toContain('Tool said: done')
    expect(readFileSync(join(platform, 'made.txt'), 'utf8')).toBe('from the sandbox')
    expect(calls).toContain(sandboxPaths.exec)

    const before = calls.length
    await server.prompt(id, 'Write it. [[write: notes.md|alpha line]]')
    await follow(server, id, settled)
    expect(readFileSync(join(platform, 'notes.md'), 'utf8')).toBe('alpha line')
    expect(calls.slice(before)).toContain(sandboxPaths.fs)
  }, 30_000)

  test('an unreachable sandbox fails the tool call with a reason, and the server keeps answering', async () => {
    const server = await boot(tempBase(), {
      env: { BANGENT_SANDBOX_URL: 'http://sandbox.test', BANGENT_SANDBOX_TOKEN: token },
      sandboxFetch: () => Promise.reject(new TypeError('connection refused')),
    })
    servers.push(server)
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    await server.prompt(id, 'Run. [[bash: echo hi]]')
    const { view } = await follow(server, id, settled, { from: snapshot })
    expect(toolErrors(view).join('\n')).toContain('the sandbox at http://sandbox.test is unreachable')
    expect((await server.call('GET', '/api/sessions')).status).toBe(200)
  }, 30_000)

  test('a sandbox URL without a usable token stops the start and says what to set', () =>
    expect(boot(tempBase(), { env: { BANGENT_SANDBOX_URL: 'http://sandbox.test', BANGENT_SANDBOX_TOKEN: 'short' } })).rejects.toThrow('BANGENT_SANDBOX_TOKEN'))

  test('/tmp/pi-* allows read-only access to local truncated output files, but routes write, edit and mkdir to the sandbox', async () => {
    const sandboxTmp = join(tempBase(), 'sandbox-tmp')
    mkdirSync(sandboxTmp, { recursive: true })
    const service = createSandboxService({ token, env: { PATH: process.env.PATH, HOME: process.env.HOME } })
    services.push(service)
    const seen: Array<{ pathname: string; op?: string; path?: string; write?: boolean }> = []
    const hostTmp = tmpdir()
    const remap = (path: string) => (path.startsWith(`${hostTmp}/pi-escape-`) ? join(sandboxTmp, path.slice(hostTmp.length + 1)) : path)
    const server = await boot(tempBase(), {
      env: { BANGENT_SANDBOX_URL: 'http://sandbox.test', BANGENT_SANDBOX_TOKEN: token },
      sandboxFetch: async (request) => {
        const pathname = new URL(request.url).pathname
        if (pathname === sandboxPaths.fs || pathname === sandboxPaths.read) {
          const body = parseTestBody<{ op?: string; path?: string; write?: boolean; content?: string }>(await request.text())
          const rawPath = typeof body.path === 'string' ? body.path : undefined
          seen.push({
            pathname,
            ...(typeof body.op === 'string' && { op: body.op }),
            ...(rawPath !== undefined && { path: rawPath }),
            ...(typeof body.write === 'boolean' && { write: body.write }),
          })
          const next = rawPath !== undefined ? { ...body, path: remap(rawPath) } : body
          return service.fetch(new Request(request.url, { method: request.method, headers: request.headers, body: JSON.stringify(next) }))
        }
        seen.push({ pathname })
        return service.fetch(request)
      },
    })
    servers.push(server)
    const id = await server.session()

    const tag = crypto.randomUUID().slice(0, 8)
    const writePath = join(hostTmp, `pi-escape-write-${tag}.txt`)
    const nestedPath = join(hostTmp, `pi-escape-dir-${tag}`, 'sub', 'nested.txt')
    const editPath = join(hostTmp, `pi-escape-edit-${tag}.txt`)
    const localTruncated = join(hostTmp, `pi-bash-readonly-${tag}.log`)
    extraFiles.push(writePath, join(hostTmp, `pi-escape-dir-${tag}`), editPath, localTruncated)

    // 1. write to /tmp/pi-* must hit sandbox, never agent local tmpdir.
    const snap1 = await server.snapshot(id)
    await server.prompt(id, `Write it. [[write: ${writePath}|sandbox-only]]`)
    await follow(server, id, settled, { from: snap1 })
    expect(existsSync(writePath)).toBe(false)
    expect(readFileSync(remap(writePath), 'utf8')).toBe('sandbox-only')
    expect(seen.some((entry) => entry.pathname === sandboxPaths.fs && entry.op === 'write' && entry.path === writePath)).toBe(true)

    // 2. mkdir + write under /tmp/pi-* must hit sandbox, never agent local tmpdir.
    const snap2 = await server.snapshot(id)
    await server.prompt(id, `Nest it. [[write: ${nestedPath}|nested-sandbox]]`)
    await follow(server, id, settled, { from: snap2 })
    expect(existsSync(join(hostTmp, `pi-escape-dir-${tag}`))).toBe(false)
    expect(readFileSync(remap(nestedPath), 'utf8')).toBe('nested-sandbox')
    expect(seen.some((entry) => entry.pathname === sandboxPaths.fs && entry.op === 'mkdir')).toBe(true)

    // 3. edit on /tmp/pi-* must read/access/write in sandbox and never touch a local agent file of the same name.
    writeFileSync(editPath, 'agent-secret-value')
    writeFileSync(remap(editPath), 'sandbox-before')
    const snap3 = await server.snapshot(id)
    await server.prompt(id, `Edit it. [[edit: ${editPath}|sandbox-before|sandbox-after]]`)
    await follow(server, id, settled, { from: snap3 })
    expect(readFileSync(editPath, 'utf8')).toBe('agent-secret-value')
    expect(readFileSync(remap(editPath), 'utf8')).toBe('sandbox-after')
    expect(seen.some((entry) => entry.pathname === sandboxPaths.fs && entry.op === 'access' && entry.write === true && entry.path === editPath)).toBe(true)
    expect(seen.some((entry) => entry.pathname === sandboxPaths.read && entry.path === editPath)).toBe(true)

    // 4. read on Pi's local truncated output file in tmpdir() stays local (no sandbox /fs/read call).
    writeFileSync(localTruncated, 'full-truncated-bash-output-line')
    const beforeRead = seen.length
    const snap4 = await server.snapshot(id)
    await server.prompt(id, `Read it. [[read: ${localTruncated}]]`)
    const { view } = await follow(server, id, settled, { from: snap4 })
    expect(assistantText(view)).toContain('full-truncated-bash-output-line')
    expect(seen.slice(beforeRead).some((entry) => entry.pathname === sandboxPaths.read && entry.path === localTruncated)).toBe(false)
  }, 30_000)
})

const never = () => new Promise<never>(() => {})

/** A sandbox connection that can go dead, as when the server's process is killed: requests and reads then hang forever. */
function killable(fetcher: (request: Request) => Promise<Response>) {
  let dead = false
  return {
    die: () => {
      dead = true
    },
    fetch: async (request: Request): Promise<Response> => {
      if (dead) {return never()}
      const response = await fetcher(request)
      if (!response.body) {return response}
      const reader = response.body.getReader()
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (dead) {return never()}
          const { value, done } = await reader.read()
          if (dead) {return never()}
          if (done) {controller.close()}
          else {controller.enqueue(value)}
        },
      })
      return new Response(body, { status: response.status, headers: response.headers })
    },
  }
}

async function interrupted(gate: string) {
  const service = createSandboxService({ token, env: { PATH: process.env.PATH, HOME: process.env.HOME } })
  services.push(service)
  const first = killable((request) => service.fetch(request))
  const base = tempBase()
  const env = { BANGENT_SANDBOX_URL: 'http://sandbox.test', BANGENT_SANDBOX_TOKEN: token }
  const before = await boot(base, { env, sandboxFetch: first.fetch })
  const id = await before.session()
  const snapshot = await before.snapshot(id)
  await before.prompt(id, `Wait for it. [[bash: echo started; while [ ! -f ${gate} ]; do sleep 0.05; done; echo finished-after-restart]]`)
  await follow(before, id, (view) => Object.values(view.tools).some((run) => run.running), { from: snapshot })
  first.die()
  await before.stopForRestart()
  return { base, env, id, service }
}

describe('a deployment restarts the server in the middle of a run', () => {
  test('the command keeps running in the sandbox, and the next server reads its result and lets Pi continue', async () => {
    const gate = join(tempBase(), 'go')
    const { base, env, id, service } = await interrupted(gate)
    writeFileSync(gate, '')
    const after = await boot(base, { env, sandboxFetch: (request) => service.fetch(request) })
    servers.push(after)
    await after.resumed
    expect(after.logs.join('\n')).toContain(`picked up the run a restart interrupted in ${id}`)
    const { view } = await follow(after, id, settled)
    const result = view.messages.find((message) => message.role === 'toolResult')
    expect(result?.role === 'toolResult' && result.isError).toBe(false)
    expect(result?.role === 'toolResult' && result.content.map((block) => (block.type === 'text' ? block.text : '')).join('')).toContain('started\nfinished-after-restart')
    expect(view.messages.some((message) => message.role === 'custom' && message.customType === 'bangent-resume')).toBe(true)
    expect(view.messages.at(-1)?.role).toBe('assistant')
    expect(after.store.runsInFlight()).toEqual([])
  }, 30_000)

  test('when the sandbox lost the command too, the call is marked interrupted and Pi still continues', async () => {
    const gate = join(tempBase(), 'go')
    const { base, env, id, service } = await interrupted(gate)
    await service.close()
    const fresh = createSandboxService({ token, env: { PATH: process.env.PATH, HOME: process.env.HOME } })
    services.push(fresh)
    const after = await boot(base, { env, sandboxFetch: (request) => fresh.fetch(request) })
    servers.push(after)
    await after.resumed
    const { view } = await follow(after, id, settled)
    const result = view.messages.find((message) => message.role === 'toolResult')
    expect(result?.role === 'toolResult' && result.isError).toBe(true)
    expect(result?.role === 'toolResult' && result.content.map((block) => (block.type === 'text' ? block.text : '')).join('')).toContain('Interrupted: bangent restarted')
    expect(view.messages.at(-1)?.role).toBe('assistant')
    expect(after.store.runsInFlight()).toEqual([])
  }, 30_000)

  test('a run that finished before the restart is left alone', async () => {
    const { server } = await withSandbox()
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    await server.prompt(id, 'hello')
    await follow(server, id, settled, { from: snapshot })
    expect(server.store.runsInFlight()).toEqual([])
  }, 30_000)
})
