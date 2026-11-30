import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SandboxClient, SandboxOperationError, SandboxUnavailableError } from '../src/index'
import { createSandboxService } from '../src/service'

const token = 'test-sandbox-token-0123456789'
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup(clientToken = token) {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-sandbox-'))
  dirs.push(dir)
  const service = createSandboxService({ token, env: { PATH: process.env.PATH, HOME: dir, FROM_SANDBOX: 'yes' } })
  const client = new SandboxClient({ url: 'http://sandbox.test', token: clientToken, fetch: (request) => service.fetch(request) })
  return { dir, client }
}

async function run(client: SandboxClient, command: string, cwd: string, extra: { id?: string; attach?: boolean; timeout?: number; env?: Record<string, string>; signal?: AbortSignal } = {}) {
  let output = ''
  const { signal, id = crypto.randomUUID(), ...request } = extra
  const { exitCode } = await client.exec({ id, command, cwd, ...request }, { onData: (data) => (output += data.toString()), ...(signal && { signal }) })
  return { exitCode, output }
}

describe('the sandbox service', () => {
  test('refuses a request without the token, and a token too short to start with', async () => {
    const { dir, client } = setup('wrong-token-0123456789')
    await expect(run(client, 'echo hi', dir)).rejects.toBeInstanceOf(SandboxUnavailableError)
    expect(() => createSandboxService({ token: 'short' })).toThrow('at least 16 characters')
  })

  test('runs a command in its cwd, streams its output, answers its exit code, and adds only the env it is given', async () => {
    const { dir, client } = setup()
    expect(await run(client, 'pwd; echo "$FROM_SANDBOX $PI_SESSION_ID"; exit 3', dir, { env: { PI_SESSION_ID: 's1' } })).toEqual({ exitCode: 3, output: `${dir}\nyes s1\n` })
  })

  test('a missing directory, a timeout and an abort fail as Pi’s local shell fails', async () => {
    const { dir, client } = setup()
    await expect(run(client, 'true', join(dir, 'missing'))).rejects.toThrow('Working directory does not exist')
    await expect(run(client, 'sleep 5', dir, { timeout: 1 })).rejects.toThrow('timeout:1')
    const abort = new AbortController()
    const started = Date.now()
    setTimeout(() => abort.abort(), 200)
    await expect(run(client, `sleep 5; touch ${join(dir, 'late')}`, dir, { signal: abort.signal })).rejects.toThrow('aborted')
    expect(Date.now() - started).toBeLessThan(3_000)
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
    while (!seen.includes('started')) await Bun.sleep(20)
    writeFileSync(gate, '')
    expect(await reading).toEqual({ exitCode: 0 })
    expect(await run(direct, 'ignored: the job exists', dir, { id: 'job-1', attach: true })).toEqual({ exitCode: 0, output: 'started\nfinished\n' })
    expect(await run(client, 'true', dir, { id: 'job-1' })).toEqual({ exitCode: 0, output: '' })
    service.close()
  })

  test('a command outlives the request that started it: after its reader goes away, a new one finds it mid-run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bangent-sandbox-'))
    dirs.push(dir)
    const service = createSandboxService({ token, env: { PATH: process.env.PATH, HOME: dir } })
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
    service.close()
  })

  test('attaching to a job the sandbox does not know says so with ENOJOB, and kill stops a running one', async () => {
    const { dir, client } = setup()
    const unknown = await run(client, '', dir, { id: 'never-started', attach: true }).catch((error: unknown) => error)
    expect(unknown).toBeInstanceOf(SandboxOperationError)
    expect((unknown as SandboxOperationError).code).toBe('ENOJOB')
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
    expect((missing as SandboxOperationError).code).toBe('ENOENT')
    writeFileSync(join(dir, 'shot'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(await client.fs({ op: 'mime', path: join(dir, 'shot') })).toBe('image/png')
    expect(await client.fs({ op: 'mime', path: join(dir, 'a/b/f.txt') })).toBeNull()
  })

  test('runs Pi’s grep and find where the files are', async () => {
    const { dir, client } = setup()
    writeFileSync(join(dir, 'one.ts'), 'const needle = 1\n')
    writeFileSync(join(dir, 'two.md'), 'nothing here\n')
    const grep = await client.tool('grep', dir, { pattern: 'needle' })
    expect(grep.content.map((block) => (block.type === 'text' ? block.text : '')).join('')).toContain('one.ts')
    const find = await client.tool('find', dir, { pattern: '*.md' })
    expect(find.content.map((block) => (block.type === 'text' ? block.text : '')).join('')).toContain('two.md')
  })
})
