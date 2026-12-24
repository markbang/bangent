import assert from 'node:assert/strict'
import { afterEach, describe, expect, test } from 'bun:test'
import type { ChildProcess } from 'node:child_process'
import { tracingChannel } from 'node:diagnostics_channel'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { SandboxClient, SandboxOperationError, SandboxUnavailableError } from '../src/index'
import { createSandboxService } from '../src/service'

const token = 'test-sandbox-token-0123456789'
const dirs: Array<string> = []
const services: Array<ReturnType<typeof createSandboxService>> = []

afterEach(async () => {
  for (const service of services.splice(0)) {await service.close()}
  for (const dir of dirs.splice(0)) {rmSync(dir, { recursive: true, force: true })}
})

function setup(
  clientToken = token,
  options: {
    keepMs?: number
    maxOutputBytes?: number
    maxTotalOutputBytes?: number
    sweepIntervalMs?: number
    now?: () => number
    maxReadBytes?: number
    maxBodyBytes?: number
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-sandbox-'))
  dirs.push(dir)
  const service = createSandboxService({ token, env: { PATH: process.env.PATH, HOME: dir, FROM_SANDBOX: 'yes' }, ...options })
  services.push(service)
  const client = new SandboxClient({ url: 'http://sandbox.test', token: clientToken, fetch: (request) => service.fetch(request) })
  return { dir, client, service }
}

async function run(client: SandboxClient, command: string, cwd: string, extra: { id?: string; attach?: boolean; timeout?: number; env?: Record<string, string>; signal?: AbortSignal } = {}) {
  let output = ''
  const { signal, id = crypto.randomUUID(), ...request } = extra
  const { exitCode } = await client.exec({ id, command, cwd, ...request }, { onData: (data) => (output += data.toString()), ...(signal && { signal }) })
  return { exitCode, output }
}

function traceSearchSpawns(mark: (stage: string) => void) {
  const spawns = tracingChannel<{ process: ChildProcess }>('child_process.spawn')
  const start = ({ process: child }: { process: ChildProcess }) => {
    if (!child?.spawnfile) {return}
    const name = basename(child.spawnfile, '.exe')
    if (name !== 'rg' && name !== 'fd' && name !== 'fdfind') {return}
    const tool = name === 'rg' ? 'grep' : 'find'
    mark(`${tool}.launch`)
    child.once('spawn', () => mark(`${tool}.running`))
    child.once('exit', () => mark(`${tool}.exited`))
    child.once('close', () => mark(`${tool}.closed`))
  }
  spawns.subscribe({ start })
  return () => { spawns.unsubscribe({ start }) }
}

describe('the sandbox service', () => {
  test('refuses a request without the token, and a token too short to start with', async () => {
    const { dir, client } = setup('wrong-token-0123456789')
    await assert.rejects(run(client, 'echo hi', dir), SandboxUnavailableError)
    expect(() => createSandboxService({ token: 'short' })).toThrow('at least 16 characters')
  })

  test('runs a command in its cwd, streams its output, answers its exit code, and adds only the env it is given', async () => {
    const { dir, client } = setup()
    expect(await run(client, 'pwd; echo "$FROM_SANDBOX $PI_SESSION_ID"; exit 3', dir, { env: { PI_SESSION_ID: 's1' } })).toEqual({ exitCode: 3, output: `${dir}\nyes s1\n` })
  })

  test('a missing directory, a timeout and an abort fail as Pi’s local shell fails', async () => {
    const { dir, client } = setup()
    await assert.rejects(run(client, 'true', join(dir, 'missing')), /Working directory does not exist/)
    await assert.rejects(run(client, 'sleep 5', dir, { timeout: 1 }), /timeout:1/)
    const abort = new AbortController()
    const started = Date.now()
    setTimeout(() => abort.abort(), 200)
    await assert.rejects(run(client, `sleep 5; touch ${join(dir, 'late')}`, dir, { signal: abort.signal }), /aborted/)
    expect(Date.now() - started).toBeLessThan(3000)
    await Bun.sleep(300)
    expect(await client.fs({ op: 'exists', path: join(dir, 'late') })).toBe(false)
  })

  test('a finished job is read whole by a later request, and starting an existing id does not run it again', async () => {
    const { dir, client } = setup()
    const gate = join(dir, 'go')
    const command = `echo started; while [ ! -f ${gate} ]; do sleep 0.05; done; echo finished`
    let seen = ''
    const service = createSandboxService({ token, env: { PATH: process.env.PATH, HOME: dir } })
    const direct = new SandboxClient({ url: 'http://sandbox.test', token, fetch: (request) => service.fetch(request) })
    const reading = direct.exec({ id: 'job-1', command, cwd: dir }, { onData: (data) => (seen += data.toString()) }).catch((error: unknown) => error)
    while (!seen.includes('started')) {await Bun.sleep(20)}
    writeFileSync(gate, '')
    expect(await reading).toEqual({ exitCode: 0 })
    expect(await run(direct, 'ignored: the job exists', dir, { id: 'job-1', attach: true })).toEqual({ exitCode: 0, output: 'started\nfinished\n' })
    expect(await run(client, 'true', dir, { id: 'job-1' })).toEqual({ exitCode: 0, output: '' })
    await service.close()
  })

  test('a command outlives the request that started it: after its reader goes away, a new one finds it mid-run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bangent-sandbox-'))
    dirs.push(dir)
    const service = createSandboxService({ token, env: { PATH: process.env.PATH, HOME: dir } })
    services.push(service)
    const raw = (body: unknown, signal?: AbortSignal) =>
      service.fetch(new Request('http://sandbox.test/exec', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body), ...(signal && { signal }) }))
    const gate = join(dir, 'go')
    const gone = new AbortController()
    const first = await raw({ id: 'job-2', command: `echo one; while [ ! -f ${gate} ]; do sleep 0.05; done; echo two`, cwd: dir }, gone.signal)
    const reader = first.body!.getReader()
    await reader.read()
    gone.abort()
    await reader.cancel().catch(() => {})
    const client = new SandboxClient({ url: 'http://sandbox.test', token, fetch: (request) => service.fetch(request) })
    const later = run(client, '', dir, { id: 'job-2', attach: true })
    await Bun.sleep(100)
    writeFileSync(gate, '')
    expect(await later).toEqual({ exitCode: 0, output: 'one\ntwo\n' })
    await service.close()
  })

  test('attaching to a job the sandbox does not know says so with ENOJOB, and kill stops a running one', async () => {
    const { dir, client } = setup()
    const unknown = await run(client, '', dir, { id: 'never-started', attach: true }).catch((error: unknown) => error)
    expect(unknown).toBeInstanceOf(SandboxOperationError)
    expect(unknown).toHaveProperty('code', 'ENOJOB')
    const running = run(client, `sleep 5; touch ${join(dir, 'late')}`, dir, { id: 'to-kill' }).catch((error: unknown) => error)
    await Bun.sleep(150)
    expect(await client.kill('to-kill')).toBe(true)
    expect(await running).toBeInstanceOf(SandboxOperationError)
    expect(await client.kill('to-kill')).toBe(false)
  })

  test('reads and writes files, lists and stats directories, and keeps the filesystem’s error codes', async () => {
    const { dir, client } = setup()
    await client.fs({ op: 'mkdir', path: join(dir, 'a/b') })
    await client.fs({ op: 'write', path: join(dir, 'a/b/f.txt'), content: 'héllo' })
    expect((await client.readFile(join(dir, 'a/b/f.txt'))).toString('utf8')).toBe('héllo')
    expect(await client.fs({ op: 'readdir', path: join(dir, 'a') })).toEqual(['b'])
    expect(await client.fs({ op: 'stat', path: join(dir, 'a/b') })).toEqual({ directory: true })
    expect(await client.fs({ op: 'exists', path: join(dir, 'nope') })).toBe(false)
    const missing = await client.readFile(join(dir, 'nope')).catch((error: unknown) => error)
    expect(missing).toBeInstanceOf(SandboxOperationError)
    expect(missing).toHaveProperty('code', 'ENOENT')
    writeFileSync(join(dir, 'shot'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(await client.fs({ op: 'mime', path: join(dir, 'shot') })).toBe('image/png')
    expect(await client.fs({ op: 'mime', path: join(dir, 'a/b/f.txt') })).toBeNull()
  })

  test.extend({})('runs Pi’s grep and find where the files are', async ({ signal, onTestFinished, onTestFailed }) => {
    const start = performance.now()
    const stages: Array<string> = []
    const mark = (stage: string) => { stages.push(`${stage}@${Math.round(performance.now() - start)}ms`) }
    onTestFinished(traceSearchSpawns(mark))
    signal.addEventListener('abort', () => mark('timeout'), { once: true })
    onTestFailed(() => {
      mark('failed')
      const grepOnPath = Boolean(Bun.which('rg'))
      const findOnPath = Boolean(Bun.which('fd') || Bun.which('fdfind'))
      process.stderr.write(`[grep-find] grepOnPath=${grepOnPath} findOnPath=${findOnPath} ${stages.join(' ')}\n`)
    })

    mark('setup')
    const { dir, client } = setup()
    writeFileSync(join(dir, 'one.ts'), 'const needle = 1\n')
    writeFileSync(join(dir, 'two.md'), 'nothing here\n')
    mark('grep.request')
    const grep = await client.tool('grep', dir, { pattern: 'needle' })
    mark('grep.assert')
    expect(grep.content.map((block) => (block.type === 'text' ? block.text : '')).join('')).toContain('one.ts')
    mark('find.request')
    const find = await client.tool('find', dir, { pattern: '*.md' })
    mark('find.assert')
    expect(find.content.map((block) => (block.type === 'text' ? block.text : '')).join('')).toContain('two.md')
    mark('cleanup')
  })

  test('readLocal rejects oversized files and non-regular files (FIFO) with 422 without hanging', async () => {
    const { dir, client } = setup(token, { maxReadBytes: 64 })
    const big = join(dir, 'big.bin')
    writeFileSync(big, Buffer.alloc(65, 0x61))
    const tooBig = await client.readFile(big).catch((error: unknown) => error)
    expect(tooBig).toBeInstanceOf(SandboxOperationError)
    expect(tooBig).toHaveProperty('code', 'EFBIG')

    const exact = join(dir, 'exact.bin')
    writeFileSync(exact, Buffer.alloc(64, 0x62))
    expect((await client.readFile(exact)).byteLength).toBe(64)

    const fifo = join(dir, 'pipe.fifo')
    expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0)
    const started = Date.now()
    const fifoErr = await client.readFile(fifo).catch((error: unknown) => error)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(fifoErr).toBeInstanceOf(SandboxOperationError)
    expect(fifoErr).toHaveProperty('code', 'EINVAL')
    expect(await client.fs({ op: 'mime', path: fifo })).toBeNull()
  })

  test('rejects invalid numeric parameters and oversized JSON bodies', async () => {
    const { dir, service } = setup(token, { maxBodyBytes: 256 })
    const post = (path: string, rawBody: string | ReadableStream<Uint8Array>) =>
      service.fetch(new Request(`http://sandbox.test${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: rawBody }))

    expect((await post('/exec', JSON.stringify({ id: 'j1', command: 'true', cwd: dir, from: -1 }))).status).toBe(400)
    expect((await post('/exec', JSON.stringify({ id: 'j2', command: 'true', cwd: dir, from: 1.5 }))).status).toBe(400)
    expect((await post('/exec', JSON.stringify({ id: 'j3', command: 'true', cwd: dir, timeout: 0 }))).status).toBe(400)
    expect((await post('/exec', JSON.stringify({ id: 'j4', command: 'true', cwd: dir, timeout: -5 }))).status).toBe(400)
    expect((await post('/tool', JSON.stringify({ name: 'grep', cwd: dir, params: { pattern: 'x', limit: 0 } }))).status).toBe(422)
    expect((await post('/tool', JSON.stringify({ name: 'grep', cwd: dir, params: { pattern: 'x', context: -1 } }))).status).toBe(422)
    expect((await post('/fs', JSON.stringify({ op: 'write', path: join(dir, 'x'), content: 'a'.repeat(512) }))).status).toBe(413)
  })

  test('client preserves HTTP status without throwing bare SyntaxError on non-JSON error responses', async () => {
    const cases: Array<{ label: string; response: () => Response; status: number; snippet?: string }> = [
      { label: '502 HTML', response: () => new Response('<html>502 Bad Gateway</html>', { status: 502 }), status: 502, snippet: '502 Bad Gateway' },
      { label: '502 empty', response: () => new Response('', { status: 502 }), status: 502 },
      { label: '400 malformed JSON', response: () => new Response('{not-json', { status: 400 }), status: 400, snippet: '{not-json' },
      { label: '422 HTML', response: () => new Response('<html>502 Bad Gateway</html>', { status: 422 }), status: 422, snippet: 'non-JSON' },
      { label: '422 empty', response: () => new Response('', { status: 422 }), status: 422, snippet: 'non-JSON' },
      { label: '200 empty', response: () => new Response('', { status: 200 }), status: 200, snippet: 'non-JSON' },
    ]
    for (const item of cases) {
      const badClient = new SandboxClient({ url: 'http://sandbox.test', token, fetch: async () => item.response() })
      const err = await badClient.fs({ op: 'exists', path: '/tmp' }).catch((error: unknown) => error)
      expect(err, item.label).toBeInstanceOf(SandboxUnavailableError)
      expect(err, item.label).not.toBeInstanceOf(SyntaxError)
      if (!(err instanceof SandboxUnavailableError)) {throw new Error(`expected SandboxUnavailableError for ${item.label}`)}
      expect(err.status, item.label).toBe(item.status)
      expect(err.message, item.label).toContain(String(item.status))
      if (item.snippet) {expect(err.message, item.label).toContain(item.snippet)}
    }

    const badStreamClient = new SandboxClient({
      url: 'http://sandbox.test',
      token,
      fetch: async () => new Response('<html>not ndjson</html>\n', { status: 200 }),
    })
    const streamErr = await run(badStreamClient, 'true', '/tmp').catch((error: unknown) => error)
    expect(streamErr).toBeInstanceOf(SandboxUnavailableError)
    expect(streamErr).not.toBeInstanceOf(SyntaxError)
    if (!(streamErr instanceof SandboxUnavailableError)) {throw new Error('expected SandboxUnavailableError for non-JSON exec stream')}
    expect(streamErr.status).toBe(200)
    expect(streamErr.message).toContain('200')
    expect(streamErr.message).toContain('non-JSON')
  })

  test('evicts least-recently-used finished jobs over maxTotalOutputBytes while keeping running jobs', async () => {
    let clock = 1000
    const { dir, client } = setup(token, { maxTotalOutputBytes: 120, now: () => clock })

    expect(await run(client, `printf '${'a'.repeat(50)}'`, dir, { id: 'lru-a' })).toEqual({ exitCode: 0, output: 'a'.repeat(50) })
    clock += 10
    expect(await run(client, `printf '${'b'.repeat(50)}'`, dir, { id: 'lru-b' })).toEqual({ exitCode: 0, output: 'b'.repeat(50) })
    clock += 10
    // Re-reading lru-a makes lru-b the least recently used finished job.
    expect(await run(client, '', dir, { id: 'lru-a', attach: true })).toEqual({ exitCode: 0, output: 'a'.repeat(50) })
    clock += 10
    expect(await run(client, `printf '${'c'.repeat(50)}'`, dir, { id: 'lru-c' })).toEqual({ exitCode: 0, output: 'c'.repeat(50) })

    const evicted = await run(client, '', dir, { id: 'lru-b', attach: true }).catch((error: unknown) => error)
    expect(evicted).toBeInstanceOf(SandboxOperationError)
    expect(evicted).toHaveProperty('code', 'ENOJOB')
    expect(await run(client, '', dir, { id: 'lru-a', attach: true })).toEqual({ exitCode: 0, output: 'a'.repeat(50) })
    expect(await run(client, '', dir, { id: 'lru-c', attach: true })).toEqual({ exitCode: 0, output: 'c'.repeat(50) })

    // A running job exceeding the total byte budget evicts finished jobs but is never evicted itself.
    const gate = join(dir, 'release-running')
    let seenRunning = ''
    clock += 10
    const running = client.exec(
      { id: 'lru-running', command: `printf '${'r'.repeat(80)}'; while [ ! -f ${gate} ]; do sleep 0.02; done; printf done`, cwd: dir },
      { onData: (data) => (seenRunning += data.toString()) },
    )
    while (seenRunning.length < 80) {await Bun.sleep(15)}
    const olderEvicted = await run(client, '', dir, { id: 'lru-a', attach: true }).catch((error: unknown) => error)
    expect(olderEvicted).toBeInstanceOf(SandboxOperationError)
    expect(olderEvicted).toHaveProperty('code', 'ENOJOB')
    writeFileSync(gate, '')
    expect(await running).toEqual({ exitCode: 0 })
    expect(await run(client, '', dir, { id: 'lru-running', attach: true })).toEqual({ exitCode: 0, output: `${'r'.repeat(80)}done` })
  })

  test('sweeps expired finished jobs periodically, stops the sweeper on close, and unrefs its timer', async () => {
    let clock = 1000
    let clockReads = 0
    const { dir, client, service } = setup(token, {
      keepMs: 50,
      sweepIntervalMs: 20,
      now: () => {
        clockReads += 1
        return clock
      },
    })
    expect(await run(client, 'echo temp', dir, { id: 'sweep-me' })).toEqual({ exitCode: 0, output: 'temp\n' })
    expect(await run(client, '', dir, { id: 'sweep-me', attach: true })).toEqual({ exitCode: 0, output: 'temp\n' })

    clock += 100
    await Bun.sleep(80)
    const swept = await run(client, '', dir, { id: 'sweep-me', attach: true }).catch((error: unknown) => error)
    expect(swept).toBeInstanceOf(SandboxOperationError)
    expect(swept).toHaveProperty('code', 'ENOJOB')

    await service.close()
    const readsAfterClose = clockReads
    await Bun.sleep(80)
    expect(clockReads).toBe(readsAfterClose)

    // Verify sweeper.unref() lets a process exit cleanly without calling service.close().
    const servicePath = join(import.meta.dir, '../src/service.ts')
    const started = Date.now()
    const child = Bun.spawn([
      process.execPath,
      '-e',
      `import { createSandboxService } from ${JSON.stringify(servicePath)}; createSandboxService({ token: ${JSON.stringify(token)}, sweepIntervalMs: 60000 })`,
    ], { stdout: 'pipe', stderr: 'pipe' })
    expect(await child.exited).toBe(0)
    expect(Date.now() - started).toBeLessThan(3000)
  })

  test('closing the sandbox service aborts running jobs and cancelling a stream cleans up', async () => {
    const { dir, service } = setup()
    const marker = join(dir, 'should-not-exist')
    const abort = new AbortController()
    const response = await service.fetch(
      new Request('http://sandbox.test/exec', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'close-test', command: `echo ready; sleep 10; touch ${marker}`, cwd: dir }),
        signal: abort.signal,
      }),
    )
    const reader = response.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    await reader.cancel()
    await service.close()
    await Bun.sleep(150)
    expect(Bun.file(marker).size).toBe(0)
  })

  test('serve entrypoint rejects an invalid BANGENT_SANDBOX_PORT', async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, '../src/serve.ts')], {
      env: { ...process.env, BANGENT_SANDBOX_TOKEN: token, BANGENT_SANDBOX_PORT: 'not-a-port' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const code = await child.exited
    const stderr = await new Response(child.stderr).text()
    expect(code).not.toBe(0)
    expect(stderr).toContain('BANGENT_SANDBOX_PORT')
  })
})
