import { DurableObject } from 'cloudflare:workers'
import { compatible, id, parseProfile, pickDevice, Registry } from './registry'
import type { Device, RecordOfJob } from './registry'
import { decode, encode, storageId, validCommandEnvironment } from './wire'
import type { Call, Entry, Job, MachineMessage, Rejection, RelayMessage, RunInput, Upload, Volume, PiMount } from './wire'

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
type Connection = { nodeId: string; nonce: string; ready: boolean; manifest?: boolean; batch?: boolean; project?: string; token?: string }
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
function isMessage(value: unknown): value is MachineMessage {
  if (!value || typeof value !== 'object' || !('type' in value)) { return false }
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
    if (path === '/api/nodes' && method === 'GET') {
      const project = url.searchParams.get('project') ?? undefined
      if (project !== undefined && !id(project)) { return error('Invalid project', 400) }
      const nodes = this.#db.devices().map((device) => ({
        id: device.id, name: 'Node', platform: '', arch: '', gpu: false, environment: false, piHome: false, storage: [], ...device.profile,
        online: !!this.#online(device), lastSeen: this.#seen(device), busy: this.#busy(device.id),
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
  #busy(nodeId: string): boolean { return !!this.#db.active(nodeId) || this.#volumes.has(nodeId) }

  async #revoke(nodeId: string): Promise<void> {
    const device = this.#db.device(nodeId)
    if (!device) { return }
    this.ctx.storage.kv.delete(`token:${device.tokenHash}`)
    this.ctx.storage.kv.delete(`node:${nodeId}`)
    this.#volumes.get(nodeId)?.reject(new Error('Node revoked'))
    for (const ws of this.ctx.getWebSockets(nodeId)) { ws.close(4003, 'Revoked') }
    const record = this.#db.active(nodeId)
    if (record && !record.committing) { await this.#interrupt(record, 'Node revoked') }
  }

  async start(input: RunInput): Promise<Job | Rejection> {
    const { jobId, project, command, nodeId, gpu } = input
    if (!id(jobId) || !id(project) || !command || typeof command !== 'string' || command.length > 131_072
      || (nodeId !== undefined && !id(nodeId)) || (gpu !== undefined && typeof gpu !== 'boolean')) {
      return { rejected: 'invalid-input' }
    }
    const fingerprint = await digest(JSON.stringify([project, command, nodeId, gpu]))
    const receipt = (): Job | Rejection | undefined => {
      const prior = this.#db.get(jobId)
      if (prior && prior.fingerprint !== fingerprint) { return { rejected: 'job-conflict' } }
      return prior?.job
    }
    const prior = receipt()
    if (prior) { return prior }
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
      // Another start may have reserved this ID during the RPC.
      const concurrent = receipt()
      if (concurrent) { return concurrent }
      if (!homeLoaded) { return { rejected: 'home-unavailable' } }
      if (!validCommandEnvironment(saved)) { return { rejected: 'environment-unavailable' } }
      if (Object.keys(saved).length) { environment = saved }
    }
    const defaults = this.#db.selection(project)
    if (defaults.storage.length && nodeId && nodeId !== defaults.nodeId) { return { rejected: 'storage' } }
    const selection = { ...defaults, nodeId: nodeId ?? defaults.nodeId, gpu: gpu ?? defaults.gpu, environment: !!environment, piHome: !!piHome }
    const device = pickDevice(this.#db.devices(), selection, {
      online: item => !!this.#online(item), busy: item => this.#busy(item.id),
    })
    if ('rejected' in device) { return device }
    const now = Date.now()
    const job: Job = { jobId, project, nodeId: device.id, state: 'starting', createdAt: now, updatedAt: now, exitCode: null }
    const record: RecordOfJob = { job, fingerprint, seq: 0, renewed: now }
    const connection = this.#online(device)
    if (!connection) { return { rejected: 'offline' } }
    const info = attachment(connection)
    const base = info.project === project ? info.token : undefined
    this.#db.reserve(record)
    await this.#schedule()
    const workspace = this.env.WORKSPACES.getByName(project)
    try {
      const delta = info.manifest ? await workspace.checkoutDelta(jobId, base) : undefined
      const { files, version } = delta ?? await workspace.checkout(jobId)
      const current = this.#db.active(device.id)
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
      send(ws, { type: 'launch', jobId, project, files, manifest, batch: info.batch, command, gpu: selection.gpu, storage: selection.storage, environment, piHome })
      if (manifest) { ws.serializeAttachment({ ...info, project, token: manifest.token }) }
    } catch {
      await this.#interrupt(record, 'Workspace busy or unavailable, or node disconnected during checkout')
    }
    return this.#db.require(jobId).job
  }

  // Reading the receipt and subscribing to its completion must be atomic. A
  // missed callback is recovered by the caller's durable deadline, not a rerun.
  async status(jobId: string, watcher?: string) {
    const record = this.#db.get(jobId)
    if (!record) { return null }
    const { job } = record
    const watching = this.env.RUNTIMES && ['starting', 'running', 'stopping'].includes(job.state) ? watcher : undefined
    if (watching) { this.#db.watch(record, watching) }
    return { ...job, output: this.#db.output(jobId), ...(watching && { watching: true }) }
  }

  #ended(job: Job, watcher?: string): void {
    if (!watcher || !this.env.RUNTIMES) { return }
    const runtime = this.env.RUNTIMES.getByName(watcher)
    this.ctx.waitUntil(runtime.jobEnded(job.jobId).catch(() => {}))
  }

  async run(input: RunInput): Promise<{ output: string; exitCode: number | null }> {
    const started = await this.start(input)
    if ('rejected' in started) { throw new Error(`Command rejected: ${started.rejected}`) }
    let job = started
    while (job.state === 'starting' || job.state === 'running' || job.state === 'stopping') {
      await new Promise<void>((resolve) => { setTimeout(resolve, 500) })
      job = this.#db.require(job.jobId).job
    }
    if (job.error) { throw new Error(job.error) }
    return { output: this.#db.output(job.jobId), exitCode: job.exitCode }
  }

  async stop(jobId: string): Promise<void> {
    const record = this.#db.get(jobId)
    if (!record || record.committing || !['starting', 'running', 'stopping'].includes(record.job.state)) { return }
    if (record.job.state === 'starting') {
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
    const watcher = this.#db.end(record, job.state === 'stopping' && reason === reasons.stopped ? 'stopped' : 'interrupted', reason)
    this.#ended(job, watcher)
    await this.env.WORKSPACES.getByName(job.project).abort(job.jobId).catch(() => {})
  }

  async #schedule(): Promise<void> {
    if (await this.ctx.storage.getAlarm() === null) { await this.ctx.storage.setAlarm(Date.now() + 45_000) }
  }

  async alarm(): Promise<void> {
    for (const key of this.#db.ongoing()) {
      const record = this.#db.require(key)
      const device = this.#db.device(record.job.nodeId)
      const late = Date.now() - record.renewed > 150_000
      if (late || (!device && !record.committing)) {
        if (device) { this.#socket(device)?.close(4002, 'Lease expired') }
        await this.#interrupt(record, reasons.lost)
      } else if (device && this.#online(device) && record.job.state === 'running' && !record.committing) {
        try {
          await this.env.WORKSPACES.getByName(record.job.project).renew(key)
          const current = this.#db.active(device.id)
          if (current?.job.jobId === key) {
            current.renewed = Date.now()
            this.#db.update(current)
          }
        } catch {
          const current = this.#db.active(device.id)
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
      || this.#volumes.has(nodeId) || (op !== 'read' && this.#db.active(nodeId))) {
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
    const record = this.#db.active(device.id)
    if (message.type === 'hello' && !info.ready) {
      device.profile = parseProfile(message.profile)
      device.seen = Date.now()
      this.#db.save(device)
      ws.serializeAttachment({ ...info, ready: true, manifest: message.manifest === true, batch: message.batch === true })
      const active = record?.version === undefined ? null : {
        jobId: record.job.jobId, seq: record.seq, stopping: record.job.state === 'stopping',
      }
      send(ws, { type: 'welcome', active })
      return
    }
    if (!info.ready || message.type === 'hello') { throw new Error('Not ready') }
    if (message.type === 'volumeResult') {
      const pending = this.#volumes.get(device.id)
      if (pending && pending.id === message.id) {
        if (message.error) { pending.reject(new Error('Volume operation failed. Check quota, path and offset.')) }
        else { pending.resolve(decode(message.data ?? '')) }
      }
      return
    }
    const { jobId, seq } = message
    const reply = { type: 'reply', jobId, seq } as const
    if (record?.version === undefined || record.job.jobId !== jobId || record.committing) {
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
        return
      }
      default: throw new Error('Unknown operation')
    }
    const current = this.#db.active(job.nodeId)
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
