import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'bun:test'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { chunkSize, encode, validCommandVariable } from '../../relay/src/wire'
import { NodeClient } from '../src/client'
import { checkStorage, credentials, defaults, hash, originOf, pair, profile } from '../src/config'
import type { Config } from '../src/config'
import type { VolumeRequest } from '../../relay/src/wire'
import { Docker } from '../src/docker'
import type { Executor, Task } from '../src/runner'
import { Runner } from '../src/runner'
import { Storage } from '../src/storage'

// Only Docker is replaced: the same named task survives a dropped socket or a restarted client.
class Containers implements Executor {
  readonly mode = 'docker'
  readonly starts: Array<Task> = []
  readonly removed: Array<string> = []
  readonly logs = new Map<string, Array<string>>()
  readonly codes = new Map<string, number>()
  async start(task: Task) {
    this.logs.set(task.name, [])
    this.starts.push(task)
  }
  async follow(name: string, output: (text: string) => Promise<void>, signal: AbortSignal) {
    const logs = this.logs.get(name)
    if (!logs) { throw new Error('Not found') }
    let position = 0
    for (;;) {
      signal.throwIfAborted()
      while (position < logs.length) { await output(logs[position++]) }
      const code = this.codes.get(name)
      if (code !== undefined) { return code }
      await Bun.sleep(10)
    }
  }
  async discard(name: string) { this.logs.delete(name); this.removed.push(name) }
}

async function eventually(check: () => Promise<boolean> | boolean, timeout = 6000): Promise<void> {
  const deadline = Date.now() + timeout
  while (!await check()) {
    if (Date.now() > deadline) { throw new Error('Node did not reach the expected state') }
    await Bun.sleep(25)
  }
}

async function fixture() {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, '../../relay/test/worker.ts')], external: ['cloudflare:workers'], target: 'browser',
  })
  const key = crypto.randomUUID()
  const mf = new Miniflare(convertV4MiniflareOptions({
    bindings: { TEST_KEY: key },
    name: 'relay-test', host: '127.0.0.1', modules: true, script: await outputs[0].text(), compatibilityDate: '2026-11-01',
    compatibilityFlags: ['nodejs_compat'], durableObjects: {
      COMPUTER: { className: 'ComputerFixture', useSQLite: true },
      RELAY: { className: 'RelayDO', useSQLite: true }, WORKSPACES: { className: 'WorkspaceFixture', useSQLite: true },
    },
  }))
  const origin = (await mf.ready).origin
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bangent-node-test-')))
  const clients: Array<AbortController> = []
  const tasks: Array<Promise<void>> = []
  type RequestBody = { [key: string]: string | number | boolean | Array<string> | VolumeRequest | Record<string, string> | Record<string, number> | null | undefined }
  function api(route: string, body?: RequestBody, method = body ? 'POST' : 'GET') {
    const options: RequestInit = { method, headers: { 'X-Test-Key': key }, signal: AbortSignal.timeout(8000) }
    if (body) { options.body = JSON.stringify(body) }
    return fetch(origin + route, options)
  }
  async function json(route: string, body?: RequestBody) {
    const response = await api(route, body)
    if (!response.ok) { throw new Error(`${route}: ${response.status}`) }
    const result: unknown = await response.json()
    assert(typeof result === 'boolean' || typeof result === 'string' || (result && typeof result === 'object'))
    return result
  }
  async function issue() {
    const value = await json('/api/nodes/pair', {})
    assert(value && typeof value === 'object' && 'code' in value && typeof value.code === 'string')
    return value.code
  }
  async function machine(config: Config = defaults, missing?: 'environment' | 'piHome' | 'slots') {
    const home = await mkdtemp(join(root, 'home-'))
    const code = await issue()
    await pair(home, origin, code)
    const auth = await credentials(home)
    const docker = new Containers()
    const start = () => {
      const runner = new Runner(home, docker, new Storage(home, config))
      const hello = profile(config)
      if (missing) { delete hello[missing]; delete hello.runtime }
      const client = new NodeClient(auth, hello, runner)
      const controller = new AbortController()
      clients.push(controller)
      const task = client.run(controller.signal).catch(() => {})
      tasks.push(task)
      return { client, controller, task }
    }
    const current = start()
    await eventually(async () => {
      const value = await json('/api/nodes')
      return !!value && typeof value === 'object' && 'nodes' in value && Array.isArray(value.nodes)
        && value.nodes.some((node: { id: string; online: boolean }) => node.id === auth.nodeId && node.online)
    })
    return { home, code, auth, docker, ...current, start }
  }
  async function completed(jobId: string, state = 'succeeded') {
    const path = `/api/nodes/jobs/${jobId}`
    await eventually(async () => {
      const result = await json(path)
      return !!result && typeof result === 'object' && 'state' in result && result.state === state
    })
    return json(path)
  }
  return {
    root, api, origin, json, machine, issue, completed,
    save: (variables: Record<string, string> | null) => json('/environment', { variables }),
    hibernate: () => mf.unsafeEvictDurableObject('relay-test', 'RelayDO', { name: 'owner', webSockets: 'hibernate' }),
    async [Symbol.asyncDispose]() {
      for (const controller of clients) { controller.abort() }
      await Promise.all(tasks)
      await mf.dispose()
      await rm(root, { recursive: true, force: true })
    },
  }
}

function base64(text: string) { return encode(new TextEncoder().encode(text)) }
function input(jobId: string) { return { jobId, project: 'example', command: `task ${jobId}` } }

test('pairing is single-use; token stays private and revocation cuts off live and future access', async () => {
  await using env = await fixture()
  expect(() => originOf('http://example.test')).toThrow('HTTPS')
  expect(() => originOf('https://user:pass@example.test/')).toThrow('HTTPS')
  expect((await fetch(`${env.origin}/start`, { method: 'POST' })).status).toBe(401)
  const old = await env.issue()
  const node = await env.machine()
  const { nodeId, token } = node.auth
  const path = join(node.home, 'credentials.json')
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  await chmod(path, 0o644)
  await expect(credentials(node.home)).rejects.toThrow('insecure')
  for (const code of [old, node.code]) { expect((await env.api('/api/node/pair', { code })).status).toBe(401) }
  const devices = await env.json('/api/nodes')
  expect(JSON.stringify(devices)).not.toContain(token)
  expect((await env.api('/api/node/run', input('public'))).status).toBe(404)
  expect((await env.api('/api/nodes/jobs', input('public'))).status).toBe(404)
  await env.json('/api/nodes/selection', { nodeId })
  await env.json('/start', input('active'))
  await eventually(() => node.docker.starts.length === 1)
  expect((await env.api(`/api/nodes/${nodeId}`, undefined, 'DELETE')).status).toBe(200)
  await env.completed('active', 'interrupted')
  await eventually(() => node.docker.removed.length === 1)
  const socket = new WebSocket(env.origin.replace('http:', 'ws:') + '/api/node/connect', { headers: { Authorization: `Bearer ${token}` } })
  const opened = await new Promise<boolean>((resolve) => {
    socket.onopen = () => { resolve(true); socket.close() }
    socket.onerror = () => { resolve(false) }
    socket.onclose = () => { resolve(false) }
  })
  expect(opened).toBe(false)
  expect((await env.api('/start', input('revoked'))).status).toBe(409)
  expect(await env.json('/api/nodes')).toMatchObject({ nodes: [], selection: { nodeId } })
}, 20_000)

test('Home mounting distinguishes a legacy node, a busy compatible node and a failed Home read before launch', async () => {
  await using env = await fixture()
  const rejection = async (id: string, nodeId?: string) => {
    const response = await env.api('/start', { ...input(id), nodeId })
    expect(response.status).toBe(409)
    expect((await env.api(`/api/nodes/jobs/${id}`)).status).toBe(404)
    return response.json()
  }
  expect(await rejection('empty')).toEqual({ rejected: 'unpaired' })
  const old = await env.machine(defaults, 'piHome')
  expect(await env.json('/api/nodes')).toMatchObject({ nodes: [{ online: true, busy: false, piHome: false }] })
  await env.json('/mount', { enabled: true })
  expect(await rejection('legacy')).toEqual({ rejected: 'home-version' })
  const current = await env.machine()
  expect(await rejection('pinned-old', old.auth.nodeId)).toEqual({ rejected: 'home-version' })
  await env.json('/start', input('capable'))
  await eventually(() => current.docker.starts.length === 1)
  expect(await env.json('/start', input('occupied'))).toMatchObject({ state: 'queued', nodeId: current.auth.nodeId })
  await env.json('/api/nodes/jobs/occupied/stop', {})
  await env.completed('occupied', 'stopped')
  current.docker.codes.set(current.docker.starts[0].name, 0)
  await env.completed('capable')
  current.controller.abort()
  await current.task
  await eventually(async () => JSON.stringify(await env.json('/api/nodes')).includes('"online":false'))
  expect(await rejection('disconnected', current.auth.nodeId)).toEqual({ rejected: 'offline' })
  await env.json('/mount', { enabled: null })
  expect(await rejection('read-failure')).toEqual({ rejected: 'home-unavailable' })
  expect(old.docker.starts).toHaveLength(0)
  await env.json('/mount', { enabled: false })
  await env.json('/start', input('without-mount'))
  await eventually(() => old.docker.starts.length === 1)
  old.docker.codes.set(old.docker.starts[0].name, 0)
  await env.completed('without-mount')
}, 20_000)

test('owner variables follow new jobs across projects and devices, never receipts or incompatible nodes', async () => {
  await using env = await fixture()
  const old = await env.machine(defaults, 'environment')
  const legacy = { nodeId: old.auth.nodeId }
  const saved = { EXAMPLE_TOKEN: 'fixture-unquoted=$a&b' }
  await env.save(saved)
  expect(await env.json('/api/nodes')).toMatchObject({ nodes: [{ environment: false }] })
  expect(await (await env.api('/start', input('no-capable-node'))).json()).toEqual({ rejected: 'environment-version' })
  const first = await env.machine()
  expect((await env.api('/start', { ...input('pinned'), ...legacy })).status).toBe(409)
  const initial = { ...input('auto'), environment: { FROM_TOOL: 'ignored' } }
  await Promise.all([env.json('/start', initial), env.json('/start', initial)])
  await eventually(() => first.docker.starts.length === 1)
  const task = first.docker.starts[0]
  expect(task.environment).toEqual(saved)
  expect(await readFile(join(task.root, 'job.sh'), 'utf8')).toBe(initial.command)
  for (const state of [await readFile(join(first.home, 'active.json'), 'utf8'), JSON.stringify(await env.json('/api/nodes')),
    JSON.stringify(await env.json('/api/nodes/jobs/auto'))]) {
    expect(state).not.toContain(saved.EXAMPLE_TOKEN)
    expect(state).not.toContain('EXAMPLE_TOKEN')
  }
  first.docker.codes.set(task.name, 0)
  await env.completed('auto')
  const second = await env.machine()
  await env.json('/api/nodes/selection', { project: 'other', nodeId: second.auth.nodeId })
  const job = { ...input('switched'), project: 'other' }
  await env.json('/start', job)
  await eventually(() => second.docker.starts.length === 1)
  expect(second.docker.starts[0].environment).toEqual(saved)
  expect(old.docker.starts).toHaveLength(0)
  second.docker.codes.set(second.docker.starts[0].name, 0)
  await env.completed('switched')

  await env.save(null)
  expect(await env.json('/start', job)).toMatchObject({ state: 'succeeded' })
  expect(await (await env.api('/start', input('rpc-failed'))).json()).toEqual({ rejected: 'environment-unavailable' })
  for (const variables of [{ BASH_ENV: 'file' }, { EXAMPLE_TOKEN: '' }, Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`X${i}`, 'v']))]) {
    await env.save(variables)
    expect((await env.api('/start', input('invalid'))).status).toBe(409)
  }
  await env.save({})
  await env.json('/start', { ...input('cleared'), ...legacy })
  await eventually(() => old.docker.starts.length === 1)
  expect(old.docker.starts[0].environment).toBeUndefined()
  old.docker.codes.set(old.docker.starts[0].name, 0)
  await env.completed('cleared')
  expect(first.docker.starts).toHaveLength(1)
  expect(second.docker.starts).toHaveLength(1)
}, 20_000)

test('default node has no slot ceiling and resumes sparse receipts above the former limit', async () => {
  await using env = await fixture()
  const node = await env.machine()
  const { docker } = node
  for (let i = 0; i < 17; i++) {
    expect(await env.json('/start', { ...input(`job${i}`), project: `project${i}`, sessionId: 'load' })).toMatchObject({ state: 'running' })
  }
  await eventually(() => docker.starts.length === 17)
  expect(await env.json('/api/nodes')).toMatchObject({ nodes: [{ running: 17, slots: null }] })
  const high = docker.starts.find(task => task.slot === 16)
  assert(high)
  for (const task of docker.starts) { if (task !== high) { docker.codes.set(task.name, 0) } }
  await Promise.all(Array.from({ length: 16 }, (_, i) => env.completed(`job${i}`)))
  node.controller.abort()
  await node.task
  node.start()
  docker.logs.get(high.name)?.push('still running')
  docker.codes.set(high.name, 0)
  expect(await env.completed('job16')).toMatchObject({ output: 'still running' })
  expect(docker.starts).toHaveLength(17)
}, 20_000)

test('auto routing spreads bursts, rotates idle ties, and never moves pinned work', async () => {
  await using env = await fixture()
  const a = await env.machine()
  const b = await env.machine()
  const start = (project: string, nodeId?: string) => env.json('/start', { ...input(project), project, nodeId })
  await start('one')
  await eventually(() => a.docker.starts.length + b.docker.starts.length === 1)
  const [first, second] = a.docker.starts.length ? [a, b] : [b, a]
  first.docker.codes.set(first.docker.starts[0].name, 0)
  await env.completed('one')
  expect(await start('two')).toMatchObject({ nodeId: second.auth.nodeId })
  expect(await start('pinned', second.auth.nodeId)).toMatchObject({ state: 'running', nodeId: second.auth.nodeId })
  expect(await start('three')).toMatchObject({ nodeId: first.auth.nodeId })
  expect(await start('four')).toMatchObject({ nodeId: first.auth.nodeId })
  await Promise.all(['five', 'six', 'seven', 'eight'].map(project => start(project)))
  await eventually(() => first.docker.starts.length + second.docker.starts.length === 9)
  expect(await env.json('/api/nodes')).toMatchObject({ nodes: [{ running: 4 }, { running: 4 }] })
  for (const node of [a, b]) { for (const task of node.docker.starts) { node.docker.codes.set(task.name, 0) } }
  await env.completed('eight')
}, 20_000)

test('equal job counts favor the lower live pressure over the least recently used node', async () => {
  await using env = await fixture()
  async function device(cpu: number, used: number) {
    const home = await mkdtemp(join(env.root, 'stats-'))
    await pair(home, env.origin, await env.issue())
    const { token, nodeId } = await credentials(home)
    const socket = new WebSocket(env.origin.replace('http:', 'ws:') + '/api/node/connect', { headers: { Authorization: `Bearer ${token}` } })
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', profile: profile(defaults) }))
      socket.onmessage = () => resolve()
      socket.onerror = () => reject(new Error('Connection failed'))
    })
    await env.json('/start', { ...input(nodeId), project: nodeId, nodeId, sessionId: nodeId })
    socket.send(JSON.stringify({ type: 'metrics', sample: { cpu, used, total: 100, tasks: [] } }))
    await eventually(async () => JSON.stringify(await env.json(`/api/nodes/activity?session=${nodeId}`)).includes('"metrics"'))
    return { socket, nodeId }
  }
  const hot = await device(92, 30)
  const full = await device(10, 96)
  const cool = await device(25, 40)
  try {
    expect(await env.json('/start', input('routed'))).toMatchObject({ state: 'running', nodeId: cool.nodeId })
    expect(await env.json('/start', { ...input('fixed'), project: 'fixed', nodeId: hot.nodeId })).toMatchObject({ nodeId: hot.nodeId })
  } finally { for (const node of [hot, full, cool]) { node.socket.close() } }
}, 20_000)

test('queued auto work can use a newly available device but a pinned job stays put', async () => {
  await using env = await fixture()
  const a = await env.machine({ ...defaults, maxConcurrentTasks: 1 })
  await env.json('/start', input('busy'))
  await eventually(() => a.docker.starts.length === 1)
  expect(await env.json('/start', { ...input('pinned'), project: 'p', nodeId: a.auth.nodeId })).toMatchObject({ state: 'queued' })
  expect(await env.json('/start', { ...input('auto'), project: 'q' })).toMatchObject({ state: 'queued' })
  const b = await env.machine()
  await eventually(() => b.docker.starts.length === 1)
  expect(await env.json('/api/nodes/jobs/auto')).toMatchObject({ state: 'running', nodeId: b.auth.nodeId })
  expect(await env.json('/api/nodes/jobs/pinned')).toMatchObject({ state: 'queued', nodeId: a.auth.nodeId })
  b.docker.codes.set(b.docker.starts[0].name, 0)
  await env.completed('auto')
  a.docker.codes.set(a.docker.starts[0].name, 0)
  await eventually(() => a.docker.starts.length === 2)
  a.docker.codes.set(a.docker.starts[1].name, 0)
  await env.completed('pinned')
}, 20_000)

test('v1 negotiates execution independently of monitoring; drain waits for the last job', async () => {
  await using env = await fixture()
  const legacy = await env.machine(defaults, 'slots')
  const modern = await env.machine()
  const requires = { 'metrics.process': 1 }
  expect(await (await env.api('/start', { ...input('strict'), requires, nodeId: legacy.auth.nodeId })).json()).toEqual({ rejected: 'capability' })
  expect(await env.json('/start', { ...input('soft'), prefers: requires, nodeId: legacy.auth.nodeId })).toMatchObject({ state: 'running' })
  expect(await env.json('/start', { ...input('work'), project: 'modern', requires })).toMatchObject({ nodeId: modern.auth.nodeId })
  await eventually(() => modern.docker.starts.length === 1 && legacy.docker.starts.length === 1)
  modern.client.requestRestart()
  expect(modern.client.restart).toBe(false)
  modern.docker.codes.set(modern.docker.starts[0].name, 0)
  legacy.docker.codes.set(legacy.docker.starts[0].name, 0)
  await env.completed('work')
  await env.completed('soft')
  await eventually(() => { modern.client.requestRestart(); return modern.client.restart })
  await modern.task
  expect(await env.json('/start', { ...input('fallback'), prefers: requires })).toMatchObject({ nodeId: legacy.auth.nodeId })
  await env.json('/api/nodes/jobs/fallback/stop', {})
}, 20_000)

test('parallel slots resume independently; FIFO waits for the shared checkout without blocking other projects', async () => {
  await using env = await fixture()
  const node = await env.machine({ ...defaults, maxConcurrentTasks: 2 })
  const { docker } = node
  const first = { ...input('a'), sessionId: 'chat-a' }
  const second = { ...input('b'), project: 'other', sessionId: 'chat-b' }
  const waiting = { ...input('next'), sessionId: 'chat-c' }
  expect(await env.json('/start', first)).toMatchObject({ state: 'running' })
  await eventually(() => docker.starts.length === 1)
  expect(await env.json('/start', waiting)).toMatchObject({ state: 'queued' })
  expect(await env.json('/start', second)).toMatchObject({ state: 'running' })
  await eventually(() => docker.starts.length === 2)
  const [a, b] = docker.starts
  expect(a.root).not.toBe(b.root)
  expect(await env.json('/api/nodes/activity?session=chat-c')).toMatchObject({ jobs: [{ state: 'queued', position: 1, running: 2, slots: 2 }] })
  expect(await env.json('/api/nodes/activity?session=missing')).toMatchObject({ jobs: [] })
  expect(await env.json('/start', { ...input('third'), project: 'three' })).toMatchObject({ state: 'queued' })
  expect(await env.json('/start', input('last'))).toMatchObject({ state: 'queued' })
  expect(await env.json('/start', waiting)).toMatchObject({ state: 'queued' })
  expect(JSON.stringify(await env.json('/api/nodes'))).not.toContain(waiting.command)
  await env.hibernate()
  node.controller.abort()
  await node.task
  node.start()
  docker.logs.get(a.name)?.push('only-a')
  docker.logs.get(b.name)?.push('only-b')
  await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/b')).includes('only-b'))
  await env.json('/api/nodes/jobs/b/stop', {})
  await env.completed('b', 'stopped')
  await eventually(() => docker.starts.length === 3)
  expect(await env.json('/api/nodes/jobs/third')).toMatchObject({ state: 'running' })
  expect(await env.json('/api/nodes/jobs/a')).toMatchObject({ state: 'running', output: 'only-a' })
  expect(await env.json('/api/nodes/jobs/next')).toMatchObject({ state: 'queued' })
  docker.codes.set(a.name, 0)
  await env.completed('a')
  await eventually(() => docker.starts.length === 4)
  expect(docker.starts[3].root).toBe(a.root)
  expect(await env.json('/api/nodes/jobs/next')).toMatchObject({ state: 'running' })
  expect(await env.json('/api/nodes/jobs/last')).toMatchObject({ state: 'queued' })
  docker.codes.set(docker.starts[2].name, 0)
  docker.codes.set(docker.starts[3].name, 0)
  await env.completed('third')
  await env.completed('next')
  await eventually(() => docker.starts.length === 5)
  docker.codes.set(docker.starts[4].name, 0)
  await env.completed('last')
  expect(await env.json('/api/nodes/activity?session=chat-c')).toMatchObject({ jobs: [] })
}, 20_000)

test('a legacy single-slot node accepts a queue without exposing settings or running cancelled jobs', async () => {
  await using env = await fixture()
  const { docker } = await env.machine(defaults, 'slots')
  await env.json('/start', input('one'))
  await eventually(() => docker.starts.length === 1)
  const two = { ...input('two'), project: 'other' }
  expect(await env.json('/start', two)).toMatchObject({ state: 'queued' })
  await env.json('/api/nodes/jobs/two/stop', {})
  expect(await env.json('/start', two)).toMatchObject({ state: 'stopped' })
  expect(await env.json('/start', { ...input('three'), project: 'other' })).toMatchObject({ state: 'queued' })
  await env.save({ EXAMPLE_TOKEN: 'after-queue' })
  docker.codes.set(docker.starts[0].name, 0)
  await eventually(() => docker.starts.length === 2)
  expect(docker.starts[1].environment).toEqual({ EXAMPLE_TOKEN: 'after-queue' })
  docker.codes.set(docker.starts[1].name, 0)
  await env.completed('three')
  expect(docker.starts).toHaveLength(2)
}, 20_000)

test('command variable names protect the execution environment; limits count UTF-8 bytes', () => {
  for (const key of ['', '1INVALID', 'A=B', 'bad-name', 'a'.repeat(129), '__proto__', 'BANGENT_NODE_HOME', 'BANGENT_WORKSPACE',
    'Path', 'HOME', 'BASH_ENV', 'BASHOPTS', 'ENV', 'IFS', 'SHELLOPTS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS',
    'BUN_OPTIONS', 'DOCKER_HOST', 'DOCKER_CONFIG', 'GIT_SSH_COMMAND', 'PYTHONPATH']) {
    expect(validCommandVariable(key, 'nonempty')).toBe(false)
  }
  for (const value of ['', 'a\0b', 'a\rb', 'a\nb', '\uD800', '🐾'.repeat(1024) + 'x']) {
    expect(validCommandVariable('EXAMPLE_TOKEN', value)).toBe(false)
  }
  expect(validCommandVariable('_'.repeat(128), '🐾'.repeat(1024))).toBe(true)
  expect(validCommandVariable('A', ' \t ')).toBe(true)
})

test('one launch across reconnects; incremental checkout, rename/delete, modes and bytes survive device switch', async () => {
  await using env = await fixture()
  const first = await env.machine()
  await env.json('/seed', { data: 'cloud' })
  const job = input('first')
  await env.json('/start', job)
  await eventually(() => first.docker.starts.length === 1)
  const task = first.docker.starts[0]
  const work = join(task.root, 'workspace')
  expect(await readFile(join(task.root, 'job.sh'), 'utf8')).toBe(job.command)
  expect(await readFile(join(first.home, 'active.json'), 'utf8')).not.toContain(job.command)
  expect(await readFile(join(work, 'seed'), 'utf8')).toBe('cloud')
  const logs = first.docker.logs.get(task.name)
  assert(logs)
  logs.push('before\n')
  await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/first')).includes('before'))
  await env.hibernate()
  expect(await env.json('/api/nodes')).toMatchObject({ nodes: [{ id: first.auth.nodeId, online: true, busy: true }] })
  logs.push('wake\n')
  await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/first')).includes('wake'))
  first.client.disconnect()
  logs.push('after\n')
  await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/first')).includes('after'))
  expect(await env.json('/start', job)).toMatchObject({ state: 'running' })
  expect((await env.api('/start', { ...job, command: 'different' })).status).toBe(409)
  expect(first.docker.starts).toHaveLength(1)
  const data = new Uint8Array(chunkSize + 11).fill(133)
  await rename(join(work, 'seed'), join(work, 'tool'))
  await chmod(join(work, 'tool'), 0o755)
  await writeFile(join(work, 'large'), data)
  await mkdir(join(work, 'app', 'node_modules'), { recursive: true })
  await writeFile(join(work, 'app', 'node_modules', 'cached'), 'installed')
  await writeFile(join(work, 'app', 'empty'), '')
  for (let i = 0; i < 140; i++) { await writeFile(join(work, 'app', `${i}.txt`), `small ${i}`) }
  await mkdir(join(work, '.git'))
  await writeFile(join(work, '.git', 'config'), 'do not copy')
  await mkdir(join(work, 'node_modules'))
  await writeFile(join(work, 'node_modules', 'cached'), 'skip')
  await writeFile(join(task.root, 'cache', 'local'), 'cache')
  first.docker.codes.set(task.name, 0)
  expect(await env.completed('first')).toMatchObject({ output: 'before\nwake\nafter\n', exitCode: 0 })
  expect(await Bun.file(join(task.root, 'job.sh')).exists()).toBe(false)
  expect(await env.json('/run', job)).toEqual({ output: 'before\nwake\nafter\n', exitCode: 0 })
  expect(await env.json('/stats')).toMatchObject({ reads: 1, stages: 4 })
  await env.json('/start', input('incremental'))
  await eventually(() => first.docker.starts.length === 2)
  expect(await readFile(join(task.root, 'cache', 'local'), 'utf8')).toBe('cache')
  expect(await Bun.file(join(work, 'seed')).exists()).toBe(false)
  expect(await Bun.file(join(work, '.git', 'config')).exists()).toBe(false)
  expect(await readFile(join(work, 'node_modules', 'cached'), 'utf8')).toBe('skip')
  expect(await readFile(join(work, 'app', 'node_modules', 'cached'), 'utf8')).toBe('installed')
  await rm(join(work, 'app', 'empty'))
  first.docker.codes.set(first.docker.starts[1].name, 9)
  await env.completed('incremental', 'failed')
  await env.json('/start', input('delta'))
  await eventually(() => first.docker.starts.length === 3)
  expect(await Bun.file(join(work, 'app', 'empty')).exists()).toBe(false)
  expect(hash(await readFile(join(work, 'large')))).toBe(hash(data))
  first.docker.codes.set(first.docker.starts[2].name, 0)
  await env.completed('delta')
  expect(await env.json('/stats')).toMatchObject({ reads: 1, stages: 4, deltas: 1 })
  const second = await env.machine({ ...defaults, gpu: '0' })
  await env.json('/api/nodes/selection', { nodeId: second.auth.nodeId, gpu: true })
  await env.json('/start', input('switch'))
  await eventually(() => second.docker.starts.length === 1)
  const next = second.docker.starts[0]
  const remote = join(next.root, 'workspace')
  expect(next.gpu).toBe(true)
  expect(hash(await readFile(join(remote, 'large')))).toBe(hash(data))
  expect(await readFile(join(remote, 'app', '139.txt'), 'utf8')).toBe('small 139')
  expect((await stat(join(remote, 'tool'))).mode & 0o111).not.toBe(0)
  expect(await Bun.file(join(remote, 'app', 'empty')).exists()).toBe(false)
  expect(await Bun.file(join(remote, 'node_modules', 'cached')).exists()).toBe(false)
  expect(await Bun.file(join(next.root, 'cache', 'local')).exists()).toBe(false)
  // Two batches for 141 small files, plus two chunks for the large one.
  expect(await env.json('/stats')).toMatchObject({ reads: 5, stages: 4 })
  second.controller.abort()
  await second.task
  await env.json('/api/nodes/jobs/switch/stop', {})
  expect(await env.json('/api/nodes/jobs/switch')).toMatchObject({ state: 'stopping' })
  await env.json('/api/nodes/jobs/switch/stop', {})
  second.start()
  await env.completed('switch', 'stopped')
  expect(second.docker.removed).toEqual([next.name])
}, 30_000)

test('reopens a detached container; workspace conflict never relaunches or overwrites cloud edits', async () => {
  await using env = await fixture()
  const node = await env.machine()
  await env.json('/start', input('resume'))
  await eventually(() => node.docker.starts.length === 1)
  const task = node.docker.starts[0]
  node.controller.abort()
  await node.task
  node.docker.logs.get(task.name)?.push('detached')
  await writeFile(join(task.root, 'workspace', 'mine'), 'stale')
  await env.json('/seed', { data: 'newer' })
  node.start()
  await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/resume')).includes('detached'))
  node.docker.codes.set(task.name, 0)
  await env.completed('resume', 'interrupted')
  expect(await env.json('/start', input('resume'))).toMatchObject({ state: 'interrupted' })
  expect(node.docker.starts).toHaveLength(1)
  expect(await env.json('/stats')).toEqual({ reads: 0, stages: 1, deltas: 0, files: [{ path: 'seed', size: 5, hash: hash('newer') }] })
}, 20_000)

test('cold files stream through a busy device without being mounted; directory, quota and volume boundaries hold', async () => {
  await using env = await fixture()
  const nas = join(env.root, 'nas')
  const pictures = join(env.root, 'pictures')
  await mkdir(nas)
  await mkdir(pictures)
  const storage = [
    { kind: 'volume', id: 'nas', quotaBytes: 16, path: nas },
    { kind: 'directory', id: 'pictures', path: pictures },
  ] satisfies Config['storage']
  const node = await env.machine({ ...defaults, roots: [nas, pictures], storage })
  const { nodeId } = node.auth
  await symlink(node.home, join(nas, 'link'))
  for (const path of [node.home, env.root, join(nas, 'link')]) {
    const config: Config = { ...defaults, roots: [nas], storage: [{ kind: 'directory', id: 'unsafe', path }] }
    await expect(checkStorage(node.home, config)).rejects.toThrow('safe roots')
  }
  await rm(join(nas, 'link'))
  const cold = { nodeId, project: 'example', storage: 'nas', path: `bangent-blobs/${hash('cold')}`, op: 'read' } satisfies VolumeRequest
  await env.json('/volume', { ...cold, op: 'write', data: base64('co'), final: false })
  expect((await env.api('/volume', cold)).status).toBe(409)
  await env.json('/volume', { ...cold, op: 'write', data: base64('ld'), offset: 2 })
  expect(await env.json('/volume', cold)).toBe(base64('cold'))
  for (const request of [
    { ...cold, project: 'other' }, { ...cold, path: '../pictures' }, { ...cold, path: '/etc/passwd' },
    { ...cold, op: 'write', storage: 'pictures', data: base64('x') },
    { ...cold, op: 'write', data: base64('12345678901234567') },
  ]) { expect((await env.api('/volume', request)).status).toBe(409) }
  expect((await env.api('/api/nodes/selection', { storage: ['nas'] })).status).toBe(400)
  expect((await env.api('/api/nodes/selection', { nodeId, gpu: true })).status).toBe(400)
  await env.json('/api/nodes/selection', { nodeId, storage: ['nas', 'pictures'] })
  await env.json('/seed', { data: 'cold', cold })
  await env.json('/start', input('volumes'))
  await eventually(() => node.docker.starts.length === 1)
  const task = node.docker.starts[0]
  const mount = task.mounts[0].source
  expect(task.mounts[1]).toEqual({ id: 'pictures', source: pictures, readOnly: true })
  expect(await Bun.file(join(mount, cold.path)).exists()).toBe(false)
  expect(await readFile(join(task.root, 'workspace/seed'), 'utf8')).toBe('cold')
  expect((await env.api('/volume', { ...cold, op: 'delete' })).status).toBe(409)
  await writeFile(join(mount, 'keep'), 'twelve bytes')
  node.docker.codes.set(task.name, 0)
  await env.completed('volumes')
  expect(await env.json('/volume', { ...cold, path: 'keep' })).toBe(base64('twelve bytes'))
  await env.json('/start', input('overflow'))
  await eventually(() => node.docker.starts.length === 2)
  expect(await readFile(join(mount, 'keep'), 'utf8')).toBe('twelve bytes')
  await writeFile(join(mount, 'keep'), 'overflow makes 17')
  node.docker.codes.set(node.docker.starts[1].name, 0)
  await env.completed('overflow', 'interrupted')
  expect(await env.json('/volume', { ...cold, path: 'keep' })).toBe(base64('twelve bytes'))
  await env.json('/volume', { ...cold, op: 'delete' })
  expect((await env.api('/volume', cold)).status).toBe(409)
  await env.json('/start', input('links'))
  await eventually(() => node.docker.starts.length === 3)
  await symlink(join(node.home, 'credentials.json'), join(task.root, 'workspace/secret'))
  node.docker.codes.set(node.docker.starts[2].name, 0)
  await env.completed('links', 'interrupted')
  expect(await env.json('/stats')).toMatchObject({ reads: 1, stages: 0 })
}, 25_000)

function cliCommand() {
  const cli = Bun.env.BANGENT_TEST_NODE_CLI
  return cli ? [cli] : [process.execPath, join(import.meta.dir, '../src/cli.ts')]
}

test.skipIf(process.getuid?.() === 0)('CLI and real host: local consent, direct paths, reconnect, sync and process-group stop without Docker', async () => {
  await using env = await fixture()
  const home = join(env.root, 'node state')
  const data = join(env.root, 'existing project')
  const tools = join(env.root, 'tools')
  for (const path of [home, data, tools]) { await mkdir(path) }
  await writeFile(join(data, 'existing'), 'local')
  await writeFile(join(tools, 'docker'), '#!/bin/bash\ntouch "$BANGENT_NODE_HOME/docker-called"; exit 1\n', { mode: 0o755 })
  await writeFile(join(tools, 'custom-tool'), '#!/bin/bash\nprintf "from-host"\n', { mode: 0o755 })
  const config = { ...defaults, roots: [data], storage: [{ id: 'repo', kind: 'directory', path: data }] } satisfies Config
  await writeFile(join(home, 'config.json'), JSON.stringify(config))
  const command = cliCommand()
  const options = { env: { ...Bun.env, PATH: `${tools}:${Bun.env.PATH}`, BANGENT_NODE_HOME: home, TEST_NOT_FOR_JOBS: 'private' } }
  const code = await env.issue()
  const run = async (...args: Array<string>) => {
    const process = Bun.spawn([...command, ...args], {
      ...options, stdin: new TextEncoder().encode(code + '\n'), stdout: 'pipe', stderr: 'pipe',
    })
    const [exit, out, err] = await Promise.all([process.exited, new Response(process.stdout).text(), new Response(process.stderr).text()])
    expect(out + err).not.toContain(code)
    return exit
  }
  expect(await run('check')).toBe(0)
  expect(await run('pair', env.origin)).toBe(1)
  expect(await Bun.file(join(home, 'credentials.json')).exists()).toBe(false)
  expect(await run('pair', env.origin, '--allow-host')).toBe(0)
  const { nodeId, token, origin, executor } = await credentials(home)
  expect(executor).toBe('host')
  // An upgrade from 0.1 must keep its original trust boundary until the local owner opts in.
  await writeFile(join(home, 'credentials.json'), JSON.stringify({ nodeId, token, origin }))
  expect((await credentials(home)).executor).toBe('docker')
  expect(await run('mode', 'host')).toBe(1)
  expect((await credentials(home)).executor).toBe('docker')
  expect(await run('mode', 'host', '--allow-host')).toBe(0)
  expect(await run('check')).toBe(0)
  const start = () => Bun.spawn([...command, 'start'], { ...options, stdout: 'ignore' })
  let proc = start()
  try {
    await eventually(async () => (await env.api('/api/nodes/selection', { nodeId, storage: ['repo'] })).ok)
    expect(await env.json('/api/nodes')).toMatchObject({
      nodes: [{ executor: 'host', online: true, environment: true, storage: [{ id: 'repo', readOnly: false }] }],
    })
    await env.json('/seed', { data: 'cloud' })
    const saved = {
      EXAMPLE_TOKEN: 'fixture-split-token-🌐', PREFIX: 'fixture-', OVERLAP: 'token-🌐!',
      LITERAL: '  a=$HOME;$(false) "quote" \\雪\t ',
    }
    await env.save(saved)
    const script = `set -eu
      test "$PWD" = "$BANGENT_WORKSPACE"
      test -z "\${TEST_NOT_FOR_JOBS:-}"
      test "$(cat seed)" = cloud
      test "$(cat "$BANGENT_MOUNTS/repo/existing")" = local
      custom-tool >> "$BANGENT_MOUNTS/repo/live"
      echo once >> result
      /bin/bash -c 'printf "%s\\n" "$LITERAL"' >&2
      printf 'running\\n%s' "\${EXAMPLE_TOKEN:0:8}"
      while ! test -f "$BANGENT_MOUNTS/repo/go"; do sleep .1; done
      printf '%s!\\n' "\${EXAMPLE_TOKEN:8}" >&2
      echo 完成 >&2`
    const job = { ...input('native'), command: script, sessionId: 'host-chat' }
    await env.json('/start', job)
    await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/native')).includes(String.raw`running\n`))
    // A second supervisor must attach to its own receipt without displacing slot zero.
    await env.json('/api/nodes/selection', { project: 'parallel', nodeId })
    expect(await env.json('/run', { ...input('parallel'), project: 'parallel', command: 'echo slot-two' }))
      .toEqual({ output: 'slot-two\n', exitCode: 0 })
    const activity = '/api/nodes/activity?session=host-chat'
    await eventually(async () => JSON.stringify(await env.json(activity)).includes('"task":'), 10_000)
    expect(await env.json(activity)).toMatchObject({ jobs: [{ state: 'running', metrics: { cores: expect.any(Number), total: expect.any(Number) }, task: { cpu: expect.any(Number), used: expect.any(Number) } }] })
    expect(JSON.stringify(await env.json(activity))).not.toContain('EXAMPLE_TOKEN')
    const journal = await Bun.file(join(home, 'active.json')).json()
    const local = join(home, journal.name, 'status.json')
    const before = '[REDACTED]\nrunning\n'
    expect(await Bun.file(local).json()).toMatchObject({ tail: before })
    expect(await env.json('/api/nodes/jobs/native')).toMatchObject({ output: before })
    expect(JSON.stringify(journal)).not.toContain(saved.EXAMPLE_TOKEN)
    await env.save({ EXAMPLE_TOKEN: 'rotated' })
    proc.kill('SIGKILL')
    await proc.exited
    expect(await run('mode', 'docker')).toBe(1)
    await writeFile(join(data, 'go'), 'go')
    const result = { output: `${before}[REDACTED]\n完成\n`, exitCode: 0 }
    await eventually(async () => (await Bun.file(local).json()).exit === 0)
    expect(await Bun.file(local).json()).toMatchObject({ tail: result.output })
    proc = start()
    expect(await env.completed('native')).toMatchObject(result)
    expect(await env.json('/stats')).toMatchObject({ stages: 1 })
    expect(await env.json('/run', job)).toEqual(result)
    expect(await env.json('/run', { ...input('updated'), command: 'test "${#EXAMPLE_TOKEN}" = 7 && echo "$EXAMPLE_TOKEN"' }))
      .toEqual({ output: '[REDACTED]\n', exitCode: 0 })
    await env.save({})
    expect(await readFile(join(data, 'live'), 'utf8')).toBe('from-host')
    expect(await env.json('/run', { ...input('readback'), command: 'test -z "${EXAMPLE_TOKEN:-}" || exit 9; sleep 30 & cat result; exit 7' })).toEqual({ output: 'once\n', exitCode: 7 })
    await env.json('/start', { ...input('cancel'), command: `echo no > discard; (sleep 1; touch "$BANGENT_MOUNTS/repo/late") & echo ready; wait` })
    await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/cancel')).includes('ready'))
    await env.json('/api/nodes/jobs/cancel/stop', {})
    await env.completed('cancel', 'stopped')
    await Bun.sleep(1100)
    expect(await Bun.file(join(data, 'late')).exists()).toBe(false)
    expect(await env.json('/stats')).toMatchObject({ stages: 1 })
    expect(await Bun.file(join(home, 'docker-called')).exists()).toBe(false)
  } finally {
    proc.kill()
    await proc.exited
  }
  expect(await run('mode', 'docker')).toBe(0)
  expect(await run('check')).toBe(1)
  expect(await Bun.file(join(home, 'docker-called')).exists()).toBe(true)
}, 30_000)

test.skipIf(process.getuid?.() === 0)('Docker CLI boundary: only attached stdin carries variables, truncated input never runs the script', async () => {
  await using env = await fixture()
  const home = join(env.root, 'state')
  await mkdir(home)
  await pair(home, env.origin, await env.issue(), 'docker')
  // Stand in for the engine but execute the real container entrypoint in a clean Bash.
  await writeFile(join(env.root, 'docker'), `#!/bin/bash
set -eu
[[ $* != *fixture-private* && $* != *EXAMPLE_TOKEN* && -z \${EXAMPLE_TOKEN+x} ]] || exit 1
case $1 in
  info) echo linux ;;
  image|rm) ;;
  stats) echo "\${!#} 137.50% 18.25MiB / 2GiB" ;;
  create)
    [[ " $* " == *' --interactive --log-driver none '* ]] || exit 1
    printf '%s' "\${!#}" > "$BANGENT_NODE_HOME/entry" ;;
  start)
    [[ $2 == --attach && $3 == --interactive ]] || exit 1
    cd "$BANGENT_NODE_HOME"/projects/*
    entry=$(<"$BANGENT_NODE_HOME/entry")
    mount=/run/bangent-job
    if [[ -e "$BANGENT_NODE_HOME/truncate" ]]; then
      head -n 1 | env -i /bin/bash -c "\${entry/$mount/job.sh}"
    else
      exec env -i /bin/bash -c "\${entry/$mount/job.sh}"
    fi ;;
  inspect) if [[ -e "$BANGENT_NODE_HOME/truncate" ]]; then echo exited:125; else echo exited:0; fi ;;
  *) exit 1 ;;
esac\n`, { mode: 0o755 })
  const proc = Bun.spawn([...cliCommand(), 'start'], {
    env: { ...Bun.env, PATH: `${env.root}:${Bun.env.PATH}`, BANGENT_NODE_HOME: home }, stdout: 'pipe', stderr: 'pipe',
  })
  try {
    const { nodeId } = await credentials(home)
    await eventually(async () => (await env.api('/api/nodes/selection', { nodeId })).ok)
    const secret = '  fixture-private=☃\\"; $(exit 3)\t '
    const bulk = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`V${i}`, String(i).padEnd(4096, '\\')]))
    await env.save({ EXAMPLE_TOKEN: secret, ...bulk })
    const command = `set -eu
      test "\${#V30}" = 4096
      if read -r left; then exit 2; fi
      printf '%s\\n' "$EXAMPLE_TOKEN" >&2
      printf '%s' "$V30"`
    expect(await env.json('/run', { ...input('attached'), command })).toEqual({ output: '[REDACTED]\n[REDACTED]', exitCode: 0 })
    await env.json('/start', { ...input('container-stats'), sessionId: 'docker-chat', command: 'for i in {1..120}; do test -f done && exit 0; sleep .1; done; exit 1' })
    const activity = '/api/nodes/activity?session=docker-chat'
    await eventually(async () => JSON.stringify(await env.json(activity)).includes('"task":'), 10_000)
    expect(await env.json(activity)).toMatchObject({ jobs: [{ task: { cpu: 137.5, used: 18.25 * 1024 ** 2 } }] })
    await writeFile(join(home, 'projects', hash('example'), 'done'), '')
    await env.completed('container-stats')
    await writeFile(join(home, 'truncate'), '')
    await env.save({ EXAMPLE_TOKEN: secret })
    expect(await env.json('/run', { ...input('truncated'), command: 'echo must-not-start' })).toEqual({ output: '', exitCode: 125 })
  } finally {
    proc.kill()
    await proc.exited
    for (const stream of [proc.stdout, proc.stderr]) { expect(await new Response(stream).text()).not.toContain('fixture-private') }
  }
}, 20_000)

test.skipIf(Bun.env.BANGENT_TEST_DOCKER !== '1')('CLI and real Docker: isolation, detached execution and local cache reuse', async () => {
  await using env = await fixture()
  const home = join(env.root, 'state')
  const data = join(env.root, 'readonly')
  const volume = join(env.root, 'store')
  for (const path of [home, data, volume]) { await mkdir(path) }
  await writeFile(join(data, 'message'), 'fixture')
  const config: Config = {
    ...defaults, roots: [data, volume], storage: [
      { id: 'input', kind: 'directory', path: data },
      { id: 'output', kind: 'volume', path: volume, quotaBytes: 1024 },
    ],
  }
  await writeFile(join(home, 'config.json'), JSON.stringify(config))
  const docker = new Docker(config, home)
  await docker.verify()
  const options = { env: { ...Bun.env, BANGENT_NODE_HOME: home } }
  const command = cliCommand()
  const code = await env.issue()
  const pairing = Bun.spawn([...command, 'pair', env.origin, '--docker'], { ...options, stdin: new TextEncoder().encode(code + '\n'), stdout: 'pipe' })
  expect(await pairing.exited).toBe(0)
  expect(await new Response(pairing.stdout).text()).not.toContain(code)
  const start = () => Bun.spawn([...command, 'start'], { ...options, stdout: 'ignore' })
  let proc = start()
  try {
    const { nodeId } = await credentials(home)
    await eventually(async () => (await env.api('/api/nodes/selection', { nodeId, storage: ['input', 'output'] })).ok)
    const secret = 'docker-fixture-变量 "quoted" $(false)'
    await env.save({ EXAMPLE_TOKEN: secret })
    const script = `set -eu
      test "$(id -u)" -ne 0
      test ! -S /var/run/docker.sock
      test ! -e /cache/credentials.json
      test "$(cat /mnt/input/message)" = fixture
      if touch /forbidden /mnt/input/write 2>/dev/null; then exit 11; fi
      test ! -f /mnt/input/write
      test ! -f /forbidden
      mkdir -p node_modules && echo installed > node_modules/package
      echo stored > /mnt/output/data && echo local > /cache/proof
      echo synced > result && printf 'running\\n%s' "\${EXAMPLE_TOKEN:0:8}"
      sleep 4 && printf '%s\\ndone\\n' "\${EXAMPLE_TOKEN:8}" >&2`
    await env.json('/start', { ...input('real'), command: script })
    await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/real')).includes(String.raw`running\n`), 20_000)
    const { name } = await Bun.file(join(home, 'active.json')).json()
    const inspect = Bun.spawn(['docker', 'inspect', '--format', '{{.HostConfig.LogConfig.Type}} {{json .Config}}', name], { stdout: 'pipe' })
    const metadata = await new Response(inspect.stdout).text()
    expect(await inspect.exited).toBe(0)
    expect(metadata.startsWith('none ')).toBe(true)
    expect(metadata).not.toContain('docker-fixture')
    expect(metadata).not.toContain('EXAMPLE_TOKEN')
    proc.kill('SIGKILL')
    await proc.exited
    proc = start()
    await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/real')).includes('succeeded'), 20_000)
    expect(await env.json('/api/nodes/jobs/real')).toMatchObject({ output: 'running\n[REDACTED]\ndone\n' })
    await env.save({})
    expect(await env.json('/run', { ...input('again'), command: 'cat result node_modules/package /mnt/output/data /cache/proof' }))
      .toEqual({ output: 'synced\ninstalled\nstored\nlocal\n', exitCode: 0 })
  } finally {
    proc.kill()
    await proc.exited
    await new Runner(home, docker, new Storage(home, config)).clean()
  }
}, 60_000)
