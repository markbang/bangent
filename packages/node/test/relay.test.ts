import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'bun:test'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { chunkSize, encode } from '../../relay/src/wire'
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
      RELAY: { className: 'RelayDO', useSQLite: true }, WORKSPACES: { className: 'WorkspaceFixture', useSQLite: true },
    },
  }))
  const origin = (await mf.ready).origin
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bangent-node-test-')))
  const clients: Array<AbortController> = []
  const tasks: Array<Promise<void>> = []
  type RequestBody = { [key: string]: string | number | boolean | Array<string> | VolumeRequest | undefined }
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
  async function machine(config: Config = defaults) {
    const home = await mkdtemp(join(root, 'home-'))
    const code = await issue()
    await pair(home, origin, code)
    const auth = await credentials(home)
    const docker = new Containers()
    const start = () => {
      const runner = new Runner(home, docker, new Storage(home, config))
      const client = new NodeClient(auth, profile(config), runner)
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
  expect(await env.json('/stats')).toMatchObject({ reads: 1, stages: 4 })
  const second = await env.machine({ ...defaults, gpu: '0' })
  await env.json('/api/nodes/selection', { nodeId: second.auth.nodeId, gpu: true })
  await env.json('/start', input('switch'))
  await eventually(() => second.docker.starts.length === 1)
  const next = second.docker.starts[0]
  const remote = join(next.root, 'workspace')
  expect(next.gpu).toBe(true)
  expect(hash(await readFile(join(remote, 'large')))).toBe(hash(data))
  expect((await stat(join(remote, 'tool'))).mode & 0o111).not.toBe(0)
  expect(await Bun.file(join(remote, 'app', 'empty')).exists()).toBe(false)
  expect(await Bun.file(join(remote, 'node_modules', 'cached')).exists()).toBe(false)
  expect(await Bun.file(join(next.root, 'cache', 'local')).exists()).toBe(false)
  expect(await env.json('/stats')).toMatchObject({ reads: 4, stages: 4 })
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
  expect(await env.json('/stats')).toEqual({ reads: 0, stages: 1, files: [{ path: 'seed', size: 5, hash: hash('newer') }] })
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
      nodes: [{ executor: 'host', online: true, storage: [{ id: 'repo', readOnly: false }] }],
    })
    await env.json('/seed', { data: 'cloud' })
    const script = `set -eu
      test "$PWD" = "$BANGENT_WORKSPACE"
      test -z "\${TEST_NOT_FOR_JOBS:-}"
      test "$(cat seed)" = cloud
      test "$(cat "$BANGENT_MOUNTS/repo/existing")" = local
      custom-tool >> "$BANGENT_MOUNTS/repo/live"
      echo once >> result
      echo running
      while ! test -f "$BANGENT_MOUNTS/repo/go"; do sleep .1; done
      echo 完成 >&2`
    const job = { ...input('native'), command: script }
    await env.json('/start', job)
    await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/native')).includes(String.raw`running\n`))
    proc.kill('SIGKILL')
    await proc.exited
    expect(await run('mode', 'docker')).toBe(1)
    await writeFile(join(data, 'go'), 'go')
    proc = start()
    expect(await env.completed('native')).toMatchObject({ output: 'running\n完成\n', exitCode: 0 })
    expect(await env.json('/stats')).toMatchObject({ stages: 1 })
    expect(await env.json('/run', job)).toEqual({ output: 'running\n完成\n', exitCode: 0 })
    expect(await readFile(join(data, 'live'), 'utf8')).toBe('from-host')
    expect(await env.json('/run', { ...input('readback'), command: 'sleep 30 & cat result; exit 7' })).toEqual({ output: 'once\n', exitCode: 7 })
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
  const docker = new Docker(config)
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
      echo synced > result && echo running && sleep 4 && echo done >&2`
    await env.json('/start', { ...input('real'), command: script })
    await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/real')).includes(String.raw`running\n`), 20_000)
    proc.kill('SIGKILL')
    await proc.exited
    proc = start()
    await eventually(async () => JSON.stringify(await env.json('/api/nodes/jobs/real')).includes('succeeded'), 20_000)
    expect(await env.json('/api/nodes/jobs/real')).toMatchObject({ output: 'running\ndone\n' })
    expect(await env.json('/run', { ...input('again'), command: 'cat result node_modules/package /mnt/output/data /cache/proof' }))
      .toEqual({ output: 'synced\ninstalled\nstored\nlocal\n', exitCode: 0 })
  } finally {
    proc.kill()
    await proc.exited
    await new Runner(home, docker, new Storage(home, config)).clean()
  }
}, 60_000)
