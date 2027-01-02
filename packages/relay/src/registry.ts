import { advertised, matches, negotiate } from './capabilities'
import type { Capabilities } from './capabilities'
import { storageId } from './wire'
import type { Job, Profile, Rejection, Selection, Storage } from './wire'

export type Device = { id: string; tokenHash: string; seen: number; connection?: string; profile?: Profile }
export type RecordOfJob = {
  job: Job
  fingerprint: string
  seq: number
  version?: number
  committing?: boolean
  renewed: number
  watcher?: string
  sessionId?: string
  requires?: Capabilities
  prefers?: Capabilities
  auto?: { environment: boolean; piHome: boolean }
  slot?: number
  gpu?: boolean
  storage?: Array<string>
}

export function id(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\p{Cc}/u.test(value)
}

export function parseProfile(input: Profile, batch = false, manifest = false): Profile {
  const { slots = 1 } = input
  if (slots !== null && (!Number.isSafeInteger(slots) || slots < 1)) { throw new Error('Invalid concurrency') }
  const { name, platform, arch, executor = 'docker', environment = false, piHome = false, gpu, storage } = input
  if (!id(name) || !id(platform) || !id(arch) || (executor !== 'host' && executor !== 'docker') || typeof gpu !== 'boolean'
    || typeof piHome !== 'boolean' || typeof environment !== 'boolean' || !Array.isArray(storage) || storage.length > 16 || new Set(storage.map((store) => store.id)).size !== storage.length) {
    throw new Error('Invalid node profile')
  }
  const stores = storage.map((store): Storage => {
    if (storageId(store.id)) {
      // Older relays require the directory flag. Only Docker enforces a read-only mount.
      if (store.kind === 'directory' && store.readOnly === true) { return { id: store.id, kind: 'directory', readOnly: executor === 'docker' } }
      if (store.kind === 'volume' && Number.isSafeInteger(store.quotaBytes) && store.quotaBytes > 0) {
        return { id: store.id, kind: 'volume', quotaBytes: store.quotaBytes, readOnly: false }
      }
    }
    throw new Error('Invalid storage')
  })
  const profile: Profile = { slots, name, platform, arch, executor, environment, piHome, gpu, storage: stores }
  const runtime = negotiate({ ...profile, runtime: input.runtime }, batch, manifest)
  if (runtime) {
    const caps = runtime.capabilities
    profile.runtime = runtime
    profile.environment = !!caps['exec.environment']
    profile.piHome = !!caps['home.mount']
    profile.gpu = !!caps['exec.gpu']
    if (!caps['exec.concurrent']) { profile.slots = 1 }
    profile.storage = stores.filter(store => !!caps[`storage.${store.kind}`])
  }
  return profile
}

export type Requirements = Selection & { requires?: Capabilities; prefers?: Capabilities; environment?: boolean; piHome?: boolean }

// Narrow the whole pool one requirement at a time. A busy compatible device
// must not look like an upgrade problem just because a legacy node is idle.
export function pickDevice(devices: Array<Device>, selection: Requirements, availability?: {
  online(device: Device): boolean
  choose(pool: Array<Device>): Device
}): Device | Rejection {
  let pool = selection.nodeId ? devices.filter(d => d.id === selection.nodeId) : devices
  if (!pool.length) { return { rejected: selection.nodeId ? 'selection' : 'unpaired' } }
  pool = pool.filter(d => d.profile && (!availability || availability.online(d)))
  if (!pool.length) { return { rejected: 'offline' } }
  if (selection.storage.length) {
    pool = pool.filter(d => selection.storage.every(key => d.profile?.storage.some(s => s.id === key)))
    if (!pool.length) { return { rejected: 'storage' } }
  }
  if (selection.gpu) {
    pool = pool.filter(d => d.profile?.gpu)
    if (!pool.length) { return { rejected: 'gpu' } }
  }
  if (selection.piHome) {
    pool = pool.filter(d => d.profile?.piHome === true)
    if (!pool.length) { return { rejected: 'home-version' } }
  }
  if (selection.environment) {
    pool = pool.filter(d => d.profile?.environment === true)
    if (!pool.length) { return { rejected: 'environment-version' } }
  }
  const required = selection.requires
  if (required) {
    pool = pool.filter(d => d.profile && matches(d.profile.runtime?.capabilities ?? advertised(d.profile, false, false), required))
    if (!pool.length) { return { rejected: 'capability' } }
  }
  return availability ? availability.choose(pool) : pool[0]
}

export function compatible(device: Device, selection: Requirements): boolean {
  return !('rejected' in pickDevice([device], selection))
}

export class Registry {
  constructor(private readonly kv: SyncKvStorage) {}

  device(nodeId: string): Device | undefined { return this.kv.get(`node:${nodeId}`) }
  devices(): Array<Device> { return Array.from(this.kv.list<Device>({ prefix: 'node:' }), ([, value]) => value) }
  save(device: Device): void { this.kv.put(`node:${device.id}`, device) }

  selection(project?: string): Selection {
    const local = project ? this.kv.get<Selection>(`project:${project}`) : undefined
    return local ?? this.kv.get<Selection>('default') ?? { nodeId: null, gpu: false, storage: [] }
  }

  select(input: Partial<Selection> & { project?: string }): Selection | undefined {
    const { nodeId = null, gpu = false, storage = [], project } = input
    if ((project !== undefined && !id(project)) || (nodeId !== null && !id(nodeId)) || typeof gpu !== 'boolean'
      || !Array.isArray(storage) || storage.length > 16 || !storage.every(storageId)
      || storage.length !== new Set(storage).size || (storage.length && !nodeId)) { return }
    const selection = { nodeId, gpu, storage }
    if (nodeId) {
      const device = this.device(nodeId)
      if (!device || !compatible(device, selection)) { return }
    }
    this.kv.put(project ? `project:${project}` : 'default', selection)
    return selection
  }

  get(jobId: string): RecordOfJob | undefined { return this.kv.get(`job:${jobId}`) }
  require(key: string): RecordOfJob {
    const record = this.get(key)
    if (!record) { throw new Error('Unknown job') }
    return record
  }
  // Slot zero retains the pre-concurrency key across Worker upgrades.
  private key(nodeId: string, slot = 0) { return slot ? `active:${nodeId}:${slot}` : `active:${nodeId}` }
  active(nodeId: string, slot = 0): RecordOfJob | undefined {
    const key = this.kv.get<string>(this.key(nodeId, slot))
    return key ? this.get(key) : undefined
  }
  running(): Array<RecordOfJob> {
    return Array.from(this.kv.list<string>({ prefix: 'active:' }), ([, key]) => this.require(key))
  }
  queue(): Array<string> { return this.kv.get<Array<string>>('queue') ?? [] }
  enqueue(record: RecordOfJob, command: string): void {
    this.kv.put(`waiting:${record.job.jobId}`, command)
    this.kv.put('queue', [...this.queue(), record.job.jobId])
    this.update(record)
  }
  dequeue(jobId: string): string {
    const command = this.kv.get<string>(`waiting:${jobId}`)
    if (!command) { throw new Error('Missing queued command') }
    this.kv.delete(`waiting:${jobId}`)
    this.kv.put('queue', this.queue().filter(key => key !== jobId))
    return command
  }
  ongoing(): Array<string> { return [...this.running().map(r => r.job.jobId), ...this.queue()] }

  list(project?: string): Array<Job> {
    const recent = this.kv.get<Array<Job>>('recent') ?? []
    return [...this.ongoing().map((key) => this.require(key).job), ...recent]
      .filter((job) => !project || job.project === project)
  }

  reserve(record: RecordOfJob): void {
    this.kv.put(this.key(record.job.nodeId, record.slot), record.job.jobId)
    this.update(record)
  }

  update(record: RecordOfJob): void {
    const { job } = record
    job.updatedAt = Date.now()
    this.kv.put(`job:${job.jobId}`, record)
  }

  watch(record: RecordOfJob, watcher: string): void {
    if (record.watcher === watcher) { return }
    this.kv.put(`job:${record.job.jobId}`, { ...record, watcher })
  }

  end(record: RecordOfJob, state: 'succeeded' | 'failed' | 'stopped' | 'interrupted', error?: string, exitCode: number | null = null) {
    const { job } = record
    const latest = this.get(job.jobId)
    if (latest?.job.state === 'queued') { this.dequeue(job.jobId) }
    else if (this.active(job.nodeId, record.slot)?.job.jobId === job.jobId) { this.kv.delete(this.key(job.nodeId, record.slot)) }
    else { return }
    delete record.watcher
    Object.assign(job, { state, error, exitCode, updatedAt: Date.now() })
    this.kv.put(`job:${job.jobId}`, { job, fingerprint: record.fingerprint, seq: record.seq, renewed: record.renewed } satisfies RecordOfJob)
    // Keep receipts after evicting the output so an old tool ID can never run twice.
    const recent = this.kv.get<Array<Job>>('recent') ?? []
    recent.unshift(job)
    if (recent.length > 100) {
      const expired = recent.pop()
      if (expired) { this.kv.delete(`out:${expired.jobId}`) }
    }
    this.kv.put('recent', recent)
    return latest?.watcher
  }

  output(jobId: string): string { return this.kv.get<string>(`out:${jobId}`) ?? '' }
  append(jobId: string, text: string, reset?: boolean): string {
    const data = (reset ? '' : this.output(jobId)) + text
    const tail = data.length > 65_536 ? `[earlier output omitted]\n${data.slice(-65_510)}` : data
    this.kv.put(`out:${jobId}`, tail)
    return tail
  }
}
