import { advertised } from '../../relay/src/capabilities'
import { version, protocol } from './runtime.json'
import { chmod, lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { storageId } from '../../relay/src/wire'
import type { Profile, Storage } from '../../relay/src/wire'

export type ExecutorMode = 'host' | 'docker'
export type Credentials = { origin: string; token: string; nodeId: string; executor: ExecutorMode }
export type Share = { id: string; path: string } & ({ kind: 'volume'; quotaBytes: number } | { kind: 'directory' })
export type Config = {
  name: string
  image: string
  network: 'none' | 'bridge'
  gpu?: string
  maxConcurrentTasks?: number
  cpus: number
  memoryMiB: number
  roots: Array<string>
  storage: Array<Share>
}
export const defaults: Config = {
  name: `${process.platform}-${process.arch}`, image: 'bangent-node:local', network: 'none',
  cpus: 2, memoryMiB: 2048, roots: [], storage: [],
}

export function hash(text: string | Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(text).digest('hex')
}

export function originOf(value: string): string {
  const url = new URL(value)
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/'
    || !(url.protocol === 'https:' || (loopback && url.protocol === 'http:'))) {
    throw new Error('Use your Worker HTTPS origin without credentials, paths or parameters.')
  }
  return url.origin
}

export async function stateDirectory(): Promise<string> {
  const dir = resolve(Bun.env.BANGENT_NODE_HOME ?? join(homedir(), '.bangent-node'))
  if (process.getuid?.() === 0 || dir === '/' || dir === homedir() || /[,"\n]/.test(dir)) {
    throw new Error('Use a non-root user with a dedicated node state directory.')
  }
  await mkdir(dir, { mode: 0o700, recursive: true })
  const stat = await lstat(dir)
  if (!stat.isDirectory() || stat.uid !== process.getuid?.()) { throw new Error('Node state must be an owned, private directory.') }
  const canonical = await realpath(dir)
  if (/[,"\n]/.test(canonical)) { throw new Error('Invalid Docker mount path.') }
  await chmod(dir, 0o700)
  return canonical
}

export async function savePrivate<T>(path: string, value: T): Promise<void> {
  const tmp = `${path}.${crypto.randomUUID()}`
  try {
    const file = await open(tmp, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify(value, null, 2))
      await file.sync()
    } finally { await file.close() }
    await rename(tmp, path)
  } finally { await rm(tmp, { force: true }) }
}

function isPair(value: unknown): value is Pick<Credentials, 'nodeId' | 'token'> {
  return !!value && typeof value === 'object' && 'nodeId' in value && typeof value.nodeId === 'string'
    && 'token' in value && typeof value.token === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value.token)
}

export async function pair(home: string, origin: string, code: string, executor: ExecutorMode = 'docker'): Promise<void> {
  const path = join(home, 'credentials.json')
  if (await Bun.file(path).exists()) { throw new Error('Already paired. Revoke the old node and remove credentials.json first.') }
  const base = originOf(origin)
  const response = await fetch(`${base}/api/node/pair`, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) { throw new Error('Pairing failed. Check the Worker origin and issue a new code.') }
  const body: unknown = await response.json()
  if (!isPair(body)) { throw new Error('Invalid pairing response.') }
  await savePrivate(path, { origin: base, nodeId: body.nodeId, token: body.token, executor })
}

export async function credentials(home: string): Promise<Credentials> {
  const path = join(home, 'credentials.json')
  const stat = await lstat(path)
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) {
    throw new Error('Refusing insecure credentials. Use a private file with mode 0600.')
  }
  const value: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (!isPair(value) || !('origin' in value) || typeof value.origin !== 'string' || value.origin !== originOf(value.origin)) {
    throw new Error('Invalid credentials. Pair again.')
  }
  // A 0.1 pairing authorized containers only. Never infer host consent from config.json.
  const executor = 'executor' in value ? value.executor : 'docker'
  if (executor !== 'docker' && executor !== 'host') { throw new Error('Invalid execution mode') }
  return { nodeId: value.nodeId, token: value.token, origin: value.origin, executor }
}

function within(parent: string, path: string): boolean { return parent === path || path.startsWith(parent + sep) }
function overlaps(a: string, b: string): boolean { return within(a, b) || within(b, a) }

export async function checkStorage(home: string, config: Config): Promise<void> {
  const { roots, storage } = config
  const paths = [home, '/etc', '/proc', '/sys', '/dev', '/run', '/var/run', '/var/lib/docker', '/root', '/private/etc', '/private/var/run',
    ...['.ssh', '.gnupg', '.docker', '.aws', '.config', '.kube'].map((name) => join(homedir(), name))]
  const invalid = new Error('Use distinct, real storage directories inside explicit safe roots, outside node state.')
  if (!Array.isArray(storage) || !Array.isArray(roots) || storage.length > 16
    || new Set(storage.map((s) => s.id)).size !== storage.length) { throw invalid }
  for (const root of roots) {
    if (!isAbsolute(root) || root === '/' || root === homedir() || root !== await realpath(root)
      || paths.some((path) => overlaps(path, root))) { throw invalid }
  }
  for (const share of storage) {
    const { path, id, kind } = share
    if (!storageId(id) || !['directory', 'volume'].includes(kind) || !roots.some((root) => within(root, path))
      || path !== await realpath(path) || /[,"\n]/.test(path) || paths.some((other) => overlaps(other, path))
      || !(await lstat(path)).isDirectory()) { throw invalid }
    if (share.kind === 'volume' && (!Number.isSafeInteger(share.quotaBytes) || share.quotaBytes <= 0)) {
      throw new Error('Each volume needs its own positive quotaBytes.')
    }
    paths.push(path)
  }
}

export async function loadConfig(home: string): Promise<Config> {
  const path = join(home, 'config.json')
  if (!await Bun.file(path).exists()) { await savePrivate(path, defaults) }
  const value: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) { throw new Error('Invalid config.json') }
  const config = { ...defaults, ...value }
  const limit = config.maxConcurrentTasks
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new Error('Omit maxConcurrentTasks or set it to a positive integer.')
  }
  if (typeof config.name !== 'string' || !config.name || config.name.length > 128 || /\p{Cc}/u.test(config.name)
    || typeof config.image !== 'string' || !/^[\w][\w./:@-]*$/.test(config.image) || !['none', 'bridge'].includes(config.network)
    || (config.gpu !== undefined && (typeof config.gpu !== 'string' || !/^(all|\d+|GPU-[\da-f-]+)$/i.test(config.gpu)))
    || !Number.isFinite(config.cpus) || config.cpus <= 0 || !Number.isInteger(config.memoryMiB) || config.memoryMiB < 64) {
    throw new Error('Check node name, Docker image, GPU, network, CPU and memory in config.json.')
  }
  await checkStorage(home, config)
  return config
}

export function profile(config: Config, executor: ExecutorMode = 'docker'): Profile {
  const storage = config.storage.map((s): Storage => s.kind === 'volume'
    ? { id: s.id, kind: 'volume', quotaBytes: s.quotaBytes, readOnly: false }
    : { id: s.id, kind: 'directory', readOnly: true })
  const node: Profile = { slots: config.maxConcurrentTasks ?? null, name: config.name, platform: process.platform, arch: process.arch, executor, environment: true, piHome: true, gpu: !!config.gpu, storage }
  const channel = Bun.env.BANGENT_NODE_CHANNEL
  node.runtime = {
    version, protocol, launcher: Bun.env.BANGENT_NODE_LAUNCHER,
    build: Bun.env.BANGENT_NODE_AOT ? 'aot' : Bun.main.startsWith('/$bunfs/') ? 'standalone' : 'js',
    channel: channel === 'stable' || channel === 'preview' || channel === 'pinned' ? channel : 'manual',
    capabilities: { ...advertised(node, true, true), 'metrics.system': 1, 'metrics.process': 1, 'runtime.drain': 1 },
  }
  return node
}
