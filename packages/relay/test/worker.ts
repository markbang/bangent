import { DurableObject } from 'cloudflare:workers'
import { RelayDO } from '../src/index'
import { chunkSize, decode, encode } from '../src/wire'
import type { Entry, RunInput, Upload, VolumeRequest } from '../src/wire'

export { RelayDO }
interface Env {
  TEST_KEY: string
  RELAY: DurableObjectNamespace<RelayDO>
  COMPUTER: DurableObjectNamespace<ComputerFixture>
  WORKSPACES: DurableObjectNamespace<WorkspaceFixture>
}

export class ComputerFixture extends DurableObject<Env> {
  #environment: Record<string, string> | null = {}
  set(environment: Record<string, string> | null) { this.#environment = environment }
  #mount: boolean | null = false
  mount(enabled: boolean | null) { this.#mount = enabled }
  piMount() {
    if (this.#mount === null) { throw new Error('Simulated private Home storage failure') }
    return this.#mount ? [] : undefined
  }
  commandEnvironment() {
    if (this.#environment === null) { throw new Error('Simulated owner storage failure') }
    return this.#environment
  }
}

async function entry(path: string, data: Uint8Array, executable?: boolean): Promise<Entry> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  const hash = Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('')
  return { path, size: data.length, hash, executable }
}

// External workspace contract. Deliberately strict offsets expose duplicate writes on reconnect.
export class WorkspaceFixture extends DurableObject<Env> {
  readonly #files = new Map<string, Entry>()
  readonly #chunks = new Map<string, Uint8Array>()
  readonly #staged = new Map<string, Uint8Array>()
  #lease?: string
  #version = 0
  #reads = 0
  #writes = 0
  #deltas = 0
  #snapshot?: { token: string; files: Map<string, Entry> }
  #cold?: VolumeRequest

  async seed(data: string, cold?: VolumeRequest): Promise<void> {
    const bytes = new TextEncoder().encode(data)
    this.#files.set('seed', await entry('seed', bytes))
    this.#chunks.set('seed', bytes)
    this.#cold = cold
    this.#version++
  }
  stats() { return { reads: this.#reads, stages: this.#writes, deltas: this.#deltas, lease: this.#lease, files: [...this.#files.values()] } }
  checkoutDelta(key: string, since?: string) {
    const snapshot = this.#snapshot
    const { version, files } = this.checkout(key)
    const token = crypto.randomUUID()
    this.#snapshot = { token, files: new Map(this.#files) }
    if (!snapshot || since !== snapshot.token) { return { version, files, token } }
    this.#deltas++
    return { version, token, files: files.filter(file => snapshot.files.get(file.path) !== file),
      removed: [...snapshot.files.keys()].filter(path => !this.#files.has(path)) }
  }
  checkout(key: string) {
    if (this.#lease && this.#lease !== key) { throw new Error('Busy') }
    this.#lease = key
    return { version: this.#version, files: [...this.#files.values()] }
  }
  renew(key: string) { if (key !== this.#lease) { throw new Error('No lease') } }
  async readChunk(key: string, path: string, offset: number) {
    this.renew(key)
    this.#reads++
    if (path === 'seed' && this.#cold) {
      return this.env.RELAY.getByName('owner').volume({ ...this.#cold, data: undefined, op: 'read', offset })
    }
    const result = this.#chunks.get(path)?.slice(offset, offset + chunkSize)
    if (!result) { throw new Error('Missing') }
    return result
  }
  async readBatch(key: string, paths: Array<string>) {
    const files = []
    for (const path of paths) { files.push(await this.readChunk(key, path, 0)) }
    this.#reads -= paths.length - 1
    return files
  }
  stageBatch(key: string, _seq: number, files: Array<Upload>) {
    for (const file of files) { this.stage(key, file.path, 0, decode(file.data)) }
    this.#writes -= files.length - 1
  }
  stage(key: string, path: string, offset: number, data: Uint8Array) {
    this.renew(key)
    this.#writes++
    const prior = this.#staged.get(path) ?? new Uint8Array()
    if (prior.length !== offset) { throw new Error('Bad chunk order') }
    const next = new Uint8Array(data.length + offset)
    next.set(prior)
    next.set(data, offset)
    this.#staged.set(path, next)
  }
  async commit(key: string, version: number, changes: Array<Entry>, removed: Array<string>) {
    this.renew(key)
    if (version !== this.#version) { throw new Error('Conflict') }
    for (const file of changes) {
      const data = this.#staged.get(file.path)
      if (!data || data.length !== file.size || (await entry(file.path, data)).hash !== file.hash) { throw new Error('Wrong hash') }
    }
    for (const path of removed) { this.#files.delete(path); this.#chunks.delete(path) }
    for (const file of changes) {
      this.#files.set(file.path, file)
      const data = this.#staged.get(file.path)
      if (data) { this.#chunks.set(file.path, data) }
    }
    this.abort(key)
    return ++this.#version
  }
  abort(key: string) { if (this.#lease === key) { this.#lease = undefined; this.#staged.clear() } }
}

// Test-only RPC adapter on an ephemeral loopback Worker. Production exposes no execution route.
export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/node/') && (!env.TEST_KEY || request.headers.get('X-Test-Key') !== env.TEST_KEY)) {
      return new Response('Unauthorized', { status: 401 })
    }
    const relay = env.RELAY.getByName('owner')
    const store = env.WORKSPACES.getByName('example')
    if (url.pathname.startsWith('/api/')) { return relay.fetch(request) }
    try {
      switch (url.pathname) {
        case '/mount': {
          const { enabled } = await request.json<{ enabled: boolean | null }>()
          await env.COMPUTER.getByName('owner').mount(enabled)
          return Response.json(true)
        }
        case '/environment': {
          const { variables } = await request.json<{ variables: Record<string, string> | null }>()
          await env.COMPUTER.getByName('owner').set(variables)
          return Response.json(true)
        }
        case '/seed': {
          const { data, cold } = await request.json<{ data: string; cold?: VolumeRequest }>()
          await store.seed(data, cold)
          return Response.json(true)
        }
        case '/stats': return Response.json(await store.stats())
        case '/run': return Response.json(await relay.run(await request.json<RunInput>()))
        case '/start': {
          const result = await relay.start(await request.json<RunInput>())
          return Response.json(result, { status: 'rejected' in result ? 409 : 200 })
        }
        case '/volume': {
          const input = await request.json<VolumeRequest>()
          const bytes = await relay.volume({ ...input, data: input.data === undefined ? undefined : decode(input.data) })
          return Response.json(encode(bytes))
        }
        default: return new Response('Unknown', { status: 404 })
      }
    } catch { return new Response('Rejected', { status: 409 }) }
  },
} satisfies ExportedHandler<Env>
