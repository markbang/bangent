import { advertised, matches, validCapabilities } from './capabilities'
import { DurableObject } from 'cloudflare:workers'
import { compatible, id, parseProfile, pickDevice, Registry } from './registry'
import type { Device, RecordOfJob, Requirements } from './registry'
import { decode, encode, slotLimit, storageId, validCommandEnvironment } from './wire'
import type { Call, Entry, Job, MachineMessage, Metrics, Rejection, RelayMessage, RunInput, Selection, TaskUsage, Upload, Volume, PiMount } from './wire'

interface Workspace {
  checkout(jobId: string): Promise<{ version: number; files: Array<Entry> }>
  checkoutDelta(jobId: string, since?: string): Promise<{ version: number; token: string; files: Array<Entry>; removed?: Array<string> }>
  renew(jobId: string): Promise<void>
  readBatch(jobId: string, paths: Array<string>): Promise<Array<Uint8Array | null>>
  stageBatch(jobId: string, seq: number, files: Array<Upload>): Promise<void>
  readChunk(jobId: string, path: string, offset: number): Promise<Uint8Array>
  stage(jobId: string, path: string, offset: number, data: Uint8Array): Promise<void>
  commit(jobId: string, version: number, changes: Array<Entry>, removed: Array<string>): Promise<number>
  abort(jobId: string): Promise<void>
}
interface Env {
  RUNTIMES?: { getByName(name: string): {
    jobOutput(jobId: string, output: string): Promise<void>
    jobEnded(jobId: string): Promise<void>
  } }
  WORKSPACES: { getByName(project: string): Workspace }
  COMPUTER?: { getByName(name: string): { commandEnvironment(): Promise<Record<string, string>>; piMount(): Promise<PiMount | undefined> } }
}
type Connection = { dispatchedAt?: number; metrics?: Omit<Metrics, 'tasks'> & { at: number }; nodeId: string; nonce: string; ready: boolean; manifest?: boolean; batch?: boolean; project?: string; token?: string }
type PendingVolume = { id: string; resolve: (data: Uint8Array) => void; reject: (error: Error) => void }

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const error = (message: string, status: number) => json({ error: message }, status)
const secret = () => encode(crypto.getRandomValues(new Uint8Array(32)))
async function digest(text: string): Promise<string> {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
}
function send(ws: WebSocket, message: RelayMessage): void { ws.send(JSON.stringify(message)) }
function isConnection(value: unknown): value is Connection {
  return !!value && typeof value === 'object' && 'nodeId' in value && 'nonce' in value && 'ready' in value
}
function attachment(ws: WebSocket): Connection {
  const info: unknown = ws.deserializeAttachment()
  if (!isConnection(info)) { throw new Error('Invalid connection') }
  return info
}
function capacity(cores?: number) {
  return cores !== undefined && Number.isFinite(cores) && cores > 0 && cores <= 1_000_000 ? { cores } : {}
}
function isMessage(value: unknown): value is MachineMessage {
  if (!value || typeof value !== 'object' || !('type' in value)) { return false }
  if (value.type === 'drain') { return true }
  if (value.type === 'telemetry') { return 'scope' in value && 'values' in value && !!value.values && typeof value.values === 'object' }
  if (value.type === 'metrics') { return 'sample' in value }
  if (value.type === 'hello') { return 'profile' in value }
  if (value.type === 'volumeResult') { return 'id' in value && typeof value.id === 'string' }
  return 'jobId' in value && typeof value.jobId === 'string' && 'seq' in value && Number.isSafeInteger(value.seq)
}
const reasons = {
  files: 'Workspace sync failed. Check file limits, permissions and unsupported links.',
  storage: 'Storage unavailable or over quota. Check the node exports.',
  sandbox: 'Execution failed. Check the paired device, its execution mode and available resources.',
  lost: 'Job no longer on node. Check its effects before retrying.',
  stopped: 'Stopped',
}

export class RelayDO extends DurableObject<Env> {
  readonly #db = new Registry(this.ctx.storage.kv)
  readonly #samples = new Map<string, TaskUsage & { at: number }>()
  readonly #volumes = new Map<string, PendingVolume>()
  readonly #inFlight = new Map<string, Promise<void>>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname
    const { method } = request
    if (path === '/api/node/connect' && method === 'GET') { return this.#connect(request) }
    if (path === '/api/node/pair' && method === 'POST') { return this.#pair(request) }
    // The gateway forwards these plural paths only after owner + CSRF checks.
    if (path === '/api/nodes/pair' && method === 'POST') {
      const code = secret()
      const expiresAt = Date.now() + 600_000
      this.ctx.storage.kv.put('pair', { hash: await digest(code), expiresAt })
      return json({ code, expiresAt })
    }
    if (path === '/api/nodes/selection' && method === 'POST') {
      const body = await request.json().catch(() => null)
      const selection = body && typeof body === 'object' && !Array.isArray(body) && this.#db.select(body)
      return selection ? json({ selection }) : error('Invalid or incompatible selection', 400)
    }
    if (path === '/api/nodes/activity' && method === 'GET') {
      const session = url.searchParams.get('session')
      if (!session || !id(session)) { return error('Invalid session', 400) }
      const running = this.#db.running()
      const queue = this.#db.queue().map(key => this.#db.require(key))
      const jobs = [...running, ...queue].flatMap(record => {
        if (record.sessionId !== session) { return [] }
        const { jobId, nodeId, state } = record.job
        const node = this.#db.device(nodeId)
        const ws = node && this.#online(node)
        const metrics = ws && attachment(ws).metrics
        const task = this.#samples.get(jobId)
        const waiting = queue.filter(r => r.job.nodeId === nodeId)
        return { jobId, state, node: node?.profile?.name, online: !!ws, slots: node?.profile?.slots === undefined ? 1 : node.profile.slots,
          running: running.filter(r => r.job.nodeId === nodeId).length, position: waiting.indexOf(record) + 1,
          task: ws && task && Date.now() - task.at < 8000 ? task : undefined,
          metrics: metrics && Date.now() - metrics.at < 8000 ? metrics : undefined }
      })
      const nodes = this.#db.devices().map(device => {
        const ws = this.#online(device)
        const runtime = device.profile?.runtime
        return { id: device.id, name: device.profile?.name ?? 'Node', online: !!ws, version: runtime?.version,
          running: running.filter(r => r.job.nodeId === device.id).length,
          queued: queue.filter(r => r.job.nodeId === device.id).length,
          metrics: this.#latest(device) }
      })
      return json({ jobs, nodes })
    }
    if (path === '/api/nodes' && method === 'GET') {
      const project = url.searchParams.get('project') ?? undefined
      if (project !== undefined && !id(project)) { return error('Invalid project', 400) }
      const running = this.#db.running()
      const nodes = this.#db.devices().map((device) => ({
        id: device.id, name: 'Node', platform: '', arch: '', gpu: false, environment: false, piHome: false, storage: [], ...device.profile,
        online: !!this.#online(device), lastSeen: this.#seen(device), busy: this.#busy(device.id, running),
        running: running.filter(r => r.job.nodeId === device.id).length,
        metrics: this.#latest(device),
      }))
      return json({ nodes, selection: this.#db.selection(project), jobs: this.#db.list(project) })
    }
    const device = /^\/api\/nodes\/([\w-]+)$/.exec(path)
    if (device && method === 'DELETE') {
      await this.#revoke(device[1])
      return json({ ok: true })
    }
    const route = /^\/api\/nodes\/jobs\/([^/]+)(\/stop)?$/.exec(path)
    if (route) {
      let key: string
      try { key = decodeURIComponent(route[1]) } catch { return error('Invalid job ID', 400) }
      if (!id(key)) { return error('Invalid job ID', 400) }
      if (method === 'POST' && route[2]) {
        await this.stop(key)
        return json({ ok: true })
      }
      if (method === 'GET' && !route[2]) {
        const job = await this.status(key)
        return job ? json(job) : error('Job not found', 404)
      }
    }
    return error('Not found', 404)
  }

  async #pair(request: Request): Promise<Response> {
    const length = Number(request.headers.get('Content-Length'))
    if (!Number.isSafeInteger(length) || length < 1 || length > 1024) { return error('Invalid pairing request', 400) }
    const body = await request.json<{ code?: string }>().catch(() => null)
    if (typeof body?.code !== 'string' || body.code.length !== 44) { return error('Invalid pairing code', 401) }
    const hash = await digest(body.code)
    const token = secret()
    const tokenHash = await digest(token)
    const kv = this.ctx.storage.kv
    const pending = kv.get<{ hash: string; expiresAt: number }>('pair')
    if (!pending || pending.expiresAt <= Date.now() || pending.hash !== hash) { return error('Invalid pairing code', 401) }
    const nodeId = crypto.randomUUID()
    kv.delete('pair')
    kv.put(`token:${tokenHash}`, nodeId)
    this.#db.save({ id: nodeId, tokenHash, seen: Date.now() })
    return json({ nodeId, token })
  }

  async #connect(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') { return error('WebSocket required', 426) }
    const token = /^Bearer (\S{44})$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const nodeId = token && this.ctx.storage.kv.get<string>(`token:${await digest(token)}`)
    const device = nodeId && this.#db.device(nodeId)
    if (!device) { return error('Invalid node credential', 401) }
    const [client, server] = Object.values(new WebSocketPair())
    for (const old of this.ctx.getWebSockets(device.id)) { old.close(4001, 'Superseded') }
    device.connection = crypto.randomUUID()
    device.seen = Date.now()
    this.#db.save(device)
    this.ctx.acceptWebSocket(server, [device.id])
    server.serializeAttachment({ nodeId: device.id, nonce: device.connection, ready: false } satisfies Connection)
    return new Response(null, { status: 101, webSocket: client })
  }

  #socket(device: Device): WebSocket | undefined {
    return this.ctx.getWebSockets(device.id).find((ws) => {
      const info = attachment(ws)
      return ws.readyState === WebSocket.OPEN && info.ready && info.nonce === device.connection
    })
  }
  #seen(device: Device): number {
    const ws = this.#socket(device)
    return (ws && this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime()) || device.seen
  }
  #online(device: Device): WebSocket | undefined {
    if (Date.now() - this.#seen(device) < 70_000) { return this.#socket(device) }
  }
  #latest(device: Device) {
    const ws = this.#online(device)
    const metrics = ws && attachment(ws).metrics
    return metrics && Date.now() - metrics.at < 75_000 ? metrics : undefined
  }
  #busy(nodeId: string, running = this.#db.running()): boolean { return running.some(r => r.job.nodeId === nodeId) || this.#volumes.has(nodeId) }

  #slot(device: Device, project: string, needs: Pick<Selection, 'gpu' | 'storage'>, running: Array<RecordOfJob>): number | undefined {
    if (this.#volumes.has(device.id) || running.some(r => r.job.project === project)) { return }
    const local = running.filter(r => r.job.nodeId === device.id)
    const limit = slotLimit(device.profile?.slots)
    // A legacy receipt has no resource list. Keep that job exclusive until it finishes.
    if (local.length >= limit || local.some(r => !r.storage || (needs.gpu && r.gpu) || r.storage.some(key => needs.storage.includes(key)))) { return }
    const occupied = new Set(local.map(r => r.slot ?? 0))
    let slot = 0
    while (occupied.has(slot)) { slot++ }
    return slot
  }

  #route(project: string, needs: Requirements, running: Array<RecordOfJob>, devices: Array<Device>) {
    const now = Date.now()
    return pickDevice(devices, needs, {
      online: device => !!this.#online(device),
      choose: pool => {
        if (pool.length === 1) { return pool[0] }
        // Count reservations as soon as they exist, before the first sample arrives.
        // Never use stale host readings as a reason to block a runnable job.
        const candidates = pool.map(device => {
          const ws = this.#socket(device)
          const info = ws && attachment(ws)
          const sample = info?.metrics
          const active = running.filter(r => r.job.nodeId === device.id).length
          const pressure = sample && now - sample.at < (active ? 8000 : 75_000) ? Math.max(sample.cpu / 100, sample.used / sample.total) : undefined
          const caps = device.profile?.runtime?.capabilities ?? (device.profile && advertised(device.profile, false, false))
          const preferred = needs.prefers && caps ? Number(matches(caps, needs.prefers)) : 0
          return { device, active, preferred, pressure, last: info?.dispatchedAt ?? 0,
            blocked: Number(this.#slot(device, project, needs, running) === undefined) }
        })
        const measured = candidates.filter(c => c.pressure !== undefined)
        const fallback = measured.reduce((sum, c) => sum + (c.pressure ?? 0), 0) / (measured.length || 1)
        candidates.sort((a, b) => a.blocked - b.blocked || b.preferred - a.preferred || a.active - b.active
          || (a.pressure ?? fallback) - (b.pressure ?? fallback) || a.last - b.last)
        return candidates[0].device
      },
    })
  }

  async #revoke(nodeId: string): Promise<void> {
    const device = this.#db.device(nodeId)
    if (!device) { return }
    this.ctx.storage.kv.delete(`token:${device.tokenHash}`)
    this.ctx.storage.kv.delete(`node:${nodeId}`)
    this.#volumes.get(nodeId)?.reject(new Error('Node revoked'))
    for (const ws of this.ctx.getWebSockets(nodeId)) { ws.close(4003, 'Revoked') }
    this.#drain()
    for (const key of this.#db.ongoing()) {
      const record = this.#db.require(key)
      if (record.job.nodeId === nodeId && !record.committing) { await this.#interrupt(record, 'Node revoked') }
    }
  }

  async start(input: RunInput): Promise<Job | Rejection> {
    const { jobId, project, command, nodeId, gpu } = input
    if (!id(jobId) || !id(project) || !command || typeof command !== 'string' || command.length > 131_072
      || (input.sessionId !== undefined && !id(input.sessionId)) || (nodeId !== undefined && !id(nodeId)) || (gpu !== undefined && typeof gpu !== 'boolean')) {
      return { rejected: 'invalid-input' }
    }
    const { requires, prefers } = input
    if ((requires !== undefined && !validCapabilities(requires)) || (prefers !== undefined && !validCapabilities(prefers))) {
      return { rejected: 'invalid-input' }
    }
    const extra = requires || prefers ? [requires, prefers] : []
    const fingerprint = await digest(JSON.stringify([project, command, nodeId, gpu, ...extra]))
    const receipt = (): Job | Rejection | undefined => {
      const prior = this.#db.get(jobId)
      if (prior && prior.fingerprint !== fingerprint) { return { rejected: 'job-conflict' } }
      return prior?.job
    }
    const prior = receipt()
    if (prior) { return prior }
    const resources = await this.#resources()
    const concurrent = receipt()
    if (concurrent) { return concurrent }
    if ('rejected' in resources) { return resources }
    const { piHome, environment } = resources
    const defaults = this.#db.selection(project)
    if (defaults.storage.length && nodeId && nodeId !== defaults.nodeId) { return { rejected: 'storage' } }
    const selection = { ...defaults, requires, prefers, nodeId: nodeId ?? defaults.nodeId, gpu: gpu ?? defaults.gpu, environment: !!environment, piHome: !!piHome }
    const running = this.#db.running()
    const device = this.#route(project, selection, running, this.#db.devices())
    if ('rejected' in device) { return device }
    const now = Date.now()
    const job: Job = { jobId, project, nodeId: device.id, state: 'starting', createdAt: now, updatedAt: now, exitCode: null }
    const record: RecordOfJob = { job, fingerprint, requires, prefers, seq: 0, renewed: now, sessionId: input.sessionId, gpu: selection.gpu, storage: selection.storage }
    const queue = this.#db.queue()
    const slot = this.#slot(device, project, selection, running)
    if (slot === undefined || queue.some(key => this.#db.require(key).job.project === project)) {
      if (queue.length >= 64) { return { rejected: 'busy' } }
      job.state = 'queued'
      if (!selection.nodeId) { record.auto = { environment: selection.environment, piHome: selection.piHome } }
      this.#db.enqueue(record, command)
      await this.#schedule()
      return job
    }
    record.slot = slot
    this.#db.reserve(record)
    await this.#launch(record, command, resources)
    return this.#db.require(jobId).job
  }

  async #resources(): Promise<{ environment?: Record<string, string>; piHome?: PiMount } | Rejection> {
    let piHome: PiMount | undefined
    let environment: Record<string, string> | undefined
    if (this.env.COMPUTER !== undefined) {
      let saved: unknown
      let homeLoaded = false
      const computer = this.env.COMPUTER.getByName('owner')
      try {
        piHome = await computer.piMount()
        homeLoaded = true
        saved = await computer.commandEnvironment()
      } catch { /* never forward RPC details */ }
      if (!homeLoaded) { return { rejected: 'home-unavailable' } }
      if (!validCommandEnvironment(saved)) { return { rejected: 'environment-unavailable' } }
      if (Object.keys(saved).length) { environment = saved }
    }
    return { environment, piHome }
  }

  // Reserve synchronously before any RPC. Skip blocked projects, not earlier jobs of the same project.
  #drain(): void {
    const queue = this.#db.queue()
    if (!queue.length) { return }
    const running = this.#db.running()
    const devices = this.#db.devices()
    const seen = new Set<string>()
    for (const key of queue) {
      const record = this.#db.require(key)
      const { project, nodeId } = record.job
      if (seen.has(project)) { continue }
      seen.add(project)
      const needs = { requires: record.requires, prefers: record.prefers, nodeId: record.auto ? null : nodeId, gpu: !!record.gpu, storage: record.storage ?? [], ...record.auto }
      const device = this.#route(project, needs, running, devices)
      if ('rejected' in device) { continue }
      const slot = this.#slot(device, project, needs, running)
      if (slot === undefined) {
        // A blocked auto job need not expire with an offline provisional node.
        if (record.auto && nodeId !== device.id) {
          record.job.nodeId = device.id
          this.#db.update(record)
        }
        continue
      }
      const command = this.#db.dequeue(key)
      record.job.nodeId = device.id
      delete record.auto
      record.job.state = 'starting'
      record.renewed = Date.now()
      record.slot = slot
      this.#db.reserve(record)
      running.push(record)
      this.ctx.waitUntil(this.#launch(record, command))
    }
  }

  async #launch(record: RecordOfJob, command: string, ready?: { environment?: Record<string, string>; piHome?: PiMount }): Promise<void> {
    const { project, jobId, nodeId } = record.job
    const workspace = this.env.WORKSPACES.getByName(project)
    try {
      await this.#schedule()
      // Never persist the owner's environment or Home files in the queue.
      const resources = ready ?? await this.#resources()
      if ('rejected' in resources) { throw new Error('Resources unavailable') }
      const { piHome, environment } = resources
      const selection = { nodeId, requires: record.requires, gpu: !!record.gpu, storage: record.storage ?? [], environment: !!environment, piHome: !!piHome }
      const device = this.#db.device(nodeId)
      const connection = device && this.#online(device)
      if (!connection || (record.slot ?? 0) >= slotLimit(device.profile?.slots) || this.#db.get(jobId)?.job.state !== 'starting') {
        throw new Error('Checkout cancelled')
      }
      const info = attachment(connection)
      const base = info.project === project ? info.token : undefined
      // Only slot zero advances the connection's single delta manifest.
      const delta = info.manifest && !record.slot ? await workspace.checkoutDelta(jobId, base) : undefined
      const { files, version } = delta ?? await workspace.checkout(jobId)
      const current = this.#db.active(device.id, record.slot)
      const connected = this.#db.device(device.id)
      const ws = connected && this.#online(connected)
      if (current?.job.jobId !== jobId || current.job.state !== 'starting' || !ws || connected.connection !== info.nonce || !compatible(connected, selection)) {
        throw new Error('Checkout cancelled')
      }
      current.version = version
      current.job.state = 'running'
      this.#db.update(current)
      // Persist the assignment before the only launch. A later connection may resume, never launch.
      const manifest = delta && { token: delta.token, base, removed: delta.removed }
      const task = connected.profile?.runtime ? { kind: 'exec' as const, version: 1 as const, requires: record.requires } : undefined
      send(ws, { type: 'launch', task, slot: record.slot, jobId, project, files, manifest, batch: info.batch, command, gpu: selection.gpu, storage: selection.storage, environment, piHome })
      ws.serializeAttachment({ ...attachment(ws), dispatchedAt: Date.now(), ...(manifest && { project, token: manifest.token }) })
    } catch {
      await this.#interrupt(record, 'Workspace busy or unavailable, or node disconnected during checkout')
    }
  }

  // Reading the receipt and subscribing to its completion must be atomic. A
  // missed callback is recovered by the caller's durable deadline, not a rerun.
  async status(jobId: string, watcher?: string) {
    const record = this.#db.get(jobId)
    if (!record) { return null }
    const { job } = record
    const watching = this.env.RUNTIMES && ['queued', 'starting', 'running', 'stopping'].includes(job.state) ? watcher : undefined
    if (watching) { this.#db.watch(record, watching) }
    return { ...job, output: this.#db.output(jobId), ...(watching && { watching: true }) }
  }

  #ended(job: Job, watcher?: string): void {
    this.#samples.delete(job.jobId)
    if (!watcher || !this.env.RUNTIMES) { return }
    const runtime = this.env.RUNTIMES.getByName(watcher)
    this.ctx.waitUntil(runtime.jobEnded(job.jobId).catch(() => {}))
  }

  async run(input: RunInput): Promise<{ output: string; exitCode: number | null }> {
    const started = await this.start(input)
    if ('rejected' in started) { throw new Error(`Command rejected: ${started.rejected}`) }
    let job = started
    while (job.state === 'queued' || job.state === 'starting' || job.state === 'running' || job.state === 'stopping') {
      await new Promise<void>((resolve) => { setTimeout(resolve, 500) })
      job = this.#db.require(job.jobId).job
    }
    if (job.error) { throw new Error(job.error) }
    return { output: this.#db.output(job.jobId), exitCode: job.exitCode }
  }

  async stop(jobId: string): Promise<void> {
    const record = this.#db.get(jobId)
    if (!record || record.committing || !['queued', 'starting', 'running', 'stopping'].includes(record.job.state)) { return }
    if (record.job.state === 'queued' || record.job.state === 'starting') {
      record.job.state = 'stopping'
      await this.#interrupt(record, reasons.stopped)
      return
    }
    if (record.job.state !== 'stopping') {
      record.job.state = 'stopping'
      this.#db.update(record)
    }
    const device = this.#db.device(record.job.nodeId)
    const ws = device && this.#socket(device)
    if (ws) { send(ws, { type: 'stop', jobId }) }
  }

  async #interrupt(record: RecordOfJob, reason: string): Promise<void> {
    const { job } = record
    const queued = this.#db.get(job.jobId)?.job.state === 'queued'
    const watcher = this.#db.end(record, job.state === 'stopping' && reason === reasons.stopped ? 'stopped' : 'interrupted', reason)
    this.#ended(job, watcher)
    if (!queued) { await this.env.WORKSPACES.getByName(job.project).abort(job.jobId).catch(() => {}) }
    this.#drain()
  }

  async #schedule(): Promise<void> {
    if (await this.ctx.storage.getAlarm() === null) { await this.ctx.storage.setAlarm(Date.now() + 45_000) }
  }

  async alarm(): Promise<void> {
    this.#drain()
    for (const key of this.#db.ongoing()) {
      const record = this.#db.require(key)
      const device = this.#db.device(record.job.nodeId)
      if (record.job.state === 'queued') {
        // Queued jobs have no lease. Only expire them after their device has gone away.
        if (!device || Date.now() - this.#seen(device) > 150_000) { await this.#interrupt(record, 'Queued node unavailable') }
        continue
      }
      const late = Date.now() - record.renewed > 150_000
      if (late || (!device && !record.committing)) {
        if (device) { this.#socket(device)?.close(4002, 'Lease expired') }
        await this.#interrupt(record, reasons.lost)
      } else if (device && this.#online(device) && record.job.state === 'running' && !record.committing) {
        try {
          await this.env.WORKSPACES.getByName(record.job.project).renew(key)
          const current = this.#db.active(device.id, record.slot)
          if (current?.job.jobId === key) {
            current.renewed = Date.now()
            this.#db.update(current)
          }
        } catch {
          const current = this.#db.active(device.id, record.slot)
          if (current?.job.jobId === key && !current.committing) {
            const connected = this.#db.device(device.id)
            if (connected) { this.#socket(connected)?.close(4002, 'Lease lost') }
            await this.#interrupt(current, 'Workspace lease lost')
          }
        }
      }
    }
    if (this.#db.ongoing().length) { await this.ctx.storage.setAlarm(Date.now() + 45_000) }
  }

  async volume(input: Volume): Promise<Uint8Array> {
    const { nodeId, storage, project, path, op, data, offset, final } = input
    const device = this.#db.device(nodeId)
    const ws = device && this.#online(device)
    if (!ws || !device.profile?.storage.some((s) => s.id === storage && s.kind === 'volume')
      || this.#volumes.has(nodeId) || (op !== 'read' && this.#busy(nodeId))) {
      throw new Error('Volume not available; check node connection and active job')
    }
    if (!id(project) || !storageId(storage) || !path || !['read', 'write', 'delete'].includes(op)
      || (data && data.byteLength > 1024 * 1024)) { throw new Error('Invalid volume request') }
    const request = { nodeId, storage, project, path, op, offset, final, data: data && encode(data) }
    const requestId = crypto.randomUUID()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<Uint8Array>((resolve, reject) => {
        this.#volumes.set(nodeId, { id: requestId, resolve, reject })
        timer = setTimeout(() => reject(new Error('Volume request timed out')), 30_000)
        send(ws, { type: 'volume', id: requestId, request })
      })
    } finally {
      if (timer !== undefined) { clearTimeout(timer) }
      this.#volumes.delete(nodeId)
      this.#drain()
    }
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const { nodeId } = attachment(ws)
    if (typeof data !== 'string' || data.length > 8 * 1024 * 1024) { ws.close(4000, 'Invalid frame'); return }
    let value: unknown
    try { value = JSON.parse(data) } catch { ws.close(4000, 'Invalid frame'); return }
    if (!isMessage(value)) { ws.close(4000, 'Invalid frame'); return }
    const message = value
    // A workspace read may itself be waiting for a cold blob on this node.
    const prior = message.type === 'volumeResult' ? undefined : this.#inFlight.get(nodeId)
    const next = (prior ?? Promise.resolve()).then(async () => {
      try { await this.#message(ws, message) } catch { ws.close(4000, 'Invalid frame') }
    })
    if (message.type !== 'volumeResult') { this.#inFlight.set(nodeId, next) }
    await next
    if (this.#inFlight.get(nodeId) === next) { this.#inFlight.delete(nodeId) }
  }

  async #message(ws: WebSocket, message: MachineMessage): Promise<void> {
    const info = attachment(ws)
    const device = this.#db.device(info.nodeId)
    if (!device || device.connection !== info.nonce) { ws.close(4001, 'Superseded'); return }
    if (message.type === 'hello' && !info.ready) {
      device.profile = parseProfile(message.profile, message.batch === true, message.manifest === true)
      const capabilities = device.profile.runtime?.capabilities
      device.seen = Date.now()
      this.#db.save(device)
      ws.serializeAttachment({ ...info, ready: true, manifest: capabilities ? (capabilities['fs.sync'] ?? 0) >= 2 : message.manifest === true, batch: capabilities ? !!capabilities['fs.batch'] : message.batch === true })
      const assignments = this.#db.running().filter(r => r.job.nodeId === device.id && r.version !== undefined)
        .map(r => ({ slot: r.slot ?? 0, jobId: r.job.jobId, seq: r.seq, stopping: r.job.state === 'stopping' }))
      send(ws, { type: 'welcome', capabilities, active: assignments.find(a => !a.slot) ?? null, assignments })
      this.#drain()
      return
    }
    if (!info.ready || message.type === 'hello') { throw new Error('Not ready') }
    if (message.type === 'drain') {
      if (device.profile?.runtime?.capabilities['runtime.drain'] && !this.#busy(device.id)) {
        // Stop admission before acknowledging. A racing reservation wins instead of being interrupted.
        ws.serializeAttachment({ ...info, ready: false })
        send(ws, { type: 'drained' })
      }
      return
    }
    if (message.type === 'telemetry') {
      const caps = device.profile?.runtime?.capabilities
      const { values, scope, jobId } = message
      const cpu = values['cpu.percent']
      const used = values['memory.used_bytes']
      if (!caps || !Number.isFinite(cpu) || cpu < 0 || !Number.isSafeInteger(used) || used < 0) { return }
      const at = Date.now()
      if (scope === 'node' && caps['metrics.system']) {
        const total = values['memory.total_bytes']
        if (cpu <= 100 && Number.isSafeInteger(total) && total > 0 && used <= total) {
          ws.serializeAttachment({ ...info, metrics: { at, cpu, used, total, ...capacity(values['cpu.cores']) } })
        }
      } else if (scope === 'job' && caps['metrics.process'] && jobId && id(jobId) && cpu <= 1_000_000) {
        const record = this.#db.get(jobId)
        if (record?.job.nodeId === device.id && record.job.state === 'running') { this.#samples.set(jobId, { at, cpu, used }) }
      }
      return
    }
    if (message.type === 'metrics') {
      const { cpu, used, total } = message.sample
      if (Number.isFinite(cpu) && cpu >= 0 && cpu <= 100 && Number.isSafeInteger(used) && Number.isSafeInteger(total)
        && total > 0 && used >= 0 && used <= total) {
        const at = Date.now()
        ws.serializeAttachment({ ...info, metrics: { at, cpu, used, total, ...capacity(message.sample.cores) } })
        const tasks = message.sample.tasks
        if (!Array.isArray(tasks) || tasks.length > slotLimit(device.profile?.slots)) { return }
        for (const task of tasks) {
          if (!task || !id(task.jobId) || !Number.isFinite(task.cpu) || task.cpu < 0 || task.cpu > 1_000_000
            || !Number.isSafeInteger(task.used) || task.used < 0) { continue }
          const record = this.#db.get(task.jobId)
          if (record?.job.nodeId === device.id && record.job.state === 'running') {
            this.#samples.set(task.jobId, { at, cpu: task.cpu, used: task.used })
          }
        }
      }
      return
    }
    if (message.type === 'volumeResult') {
      const pending = this.#volumes.get(device.id)
      if (pending && pending.id === message.id) {
        if (message.error) { pending.reject(new Error('Volume operation failed. Check quota, path and offset.')) }
        else { pending.resolve(decode(message.data ?? '')) }
      }
      return
    }
    const { jobId, seq } = message
    const record = this.#db.get(jobId)
    const reply = { type: 'reply', jobId, seq } as const
    if (record?.version === undefined || record.job.nodeId !== device.id || record.committing
      || (record.job.state !== 'running' && record.job.state !== 'stopping')) {
      send(ws, { ...reply, error: 'Not assigned' })
      return
    }
    if (record.job.state === 'stopping' && message.type !== 'fail') {
      send(ws, { type: 'stop', jobId })
      return
    }
    if (message.type === 'fail') {
      const reason = message.reason
      await this.#interrupt(record, Object.hasOwn(reasons, reason) ? reasons[reason] : reasons.lost)
      send(ws, { ...reply, error: 'Job ended' })
      return
    }
    const read = message.type === 'read' || message.type === 'readBatch'
    if (seq === record.seq && !read) { send(ws, reply); return }
    if (seq !== record.seq + 1 && seq !== record.seq) { throw new Error('Invalid sequence') }
    let data: string | undefined
    try {
      data = await this.#apply(record, message, record.version)
    } catch {
      await this.#interrupt(record, 'Workspace conflict or sync error. Check the project before retrying.')
      send(ws, { ...reply, error: 'Workspace sync failed' })
      return
    }
    send(ws, { ...reply, data })
  }

  async #apply(record: RecordOfJob, message: Call, version: number): Promise<string | undefined> {
    const { job } = record
    const { seq, jobId } = message
    const workspace = this.env.WORKSPACES.getByName(job.project)
    let data: string | undefined
    switch (message.type) {
      case 'readBatch':
        data = JSON.stringify((await workspace.readBatch(jobId, message.paths)).map(file => file && encode(file)))
        break
      case 'stageBatch':
        await workspace.stageBatch(jobId, seq, message.files)
        break
      case 'read':
        data = encode(await workspace.readChunk(jobId, message.path, message.offset))
        break
      case 'stage':
        await workspace.stage(jobId, message.path, message.offset, decode(message.data))
        break
      case 'output': {
        if (typeof message.text !== 'string' || message.text.length > 65_536) { throw new Error('Invalid output') }
        const output = this.#db.append(jobId, message.text, message.reset)
        if (record.watcher && this.env.RUNTIMES) {
          const runtime = this.env.RUNTIMES.getByName(record.watcher)
          this.ctx.waitUntil(runtime.jobOutput(jobId, output).catch(() => {}))
        }
        break
      }
      case 'finish': {
        if (!Number.isInteger(message.exitCode)) { throw new Error('Invalid exit code') }
        record.committing = true
        this.#db.update(record)
        await workspace.commit(jobId, version, message.changes, message.removed)
        const watcher = this.#db.end(record, message.exitCode === 0 ? 'succeeded' : 'failed', undefined, message.exitCode)
        this.#ended(job, watcher)
        this.#drain()
        return
      }
      default: throw new Error('Unknown operation')
    }
    const current = this.#db.active(job.nodeId, record.slot)
    if (current?.job.jobId === jobId && current.seq !== seq) {
      current.seq = seq
      this.#db.update(current)
    }
    return data
  }

  webSocketClose(ws: WebSocket, code: number): void {
    const info = attachment(ws)
    const device = this.#db.device(info.nodeId)
    if (device && device.connection === info.nonce) {
      device.seen = Date.now()
      delete device.connection
      this.#db.save(device)
      this.#volumes.get(info.nodeId)?.reject(new Error('Node disconnected'))
    }
    if (ws.readyState === WebSocket.CLOSING) { ws.close(code === 1000 ? 1000 : 4000, 'Disconnected') }
  }

  webSocketError(ws: WebSocket): void { this.webSocketClose(ws, 4000) }
}
