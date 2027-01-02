import { matches } from '../../relay/src/capabilities'
import type { Capabilities } from '../../relay/src/capabilities'
import { Monitor } from './metrics'
import { encode, slotLimit } from '../../relay/src/wire'
import type { Call, Entry, Launch, MachineMessage, Operation, Profile, RelayMessage } from '../../relay/src/wire'
import type { Credentials } from './config'
import { detach } from './runner'
import type { Runner } from './runner'

function isMessage(message: unknown): message is RelayMessage {
  return !!message && typeof message === 'object' && 'type' in message && typeof message.type === 'string'
    && ['welcome', 'drained', 'launch', 'reply', 'stop', 'volume'].includes(message.type)
}

type Pending = { call: Call; resolve: (data?: string) => void; reject: (err: Error) => void }
type LocalJob = {
  runner: Runner
  slot: number
  jobId: string
  seq: number
  stop: AbortController
  pending?: Pending
  done: Promise<void>
}

export class NodeClient {
  #socket?: WebSocket
  #ready = false
  readonly #active = new Map<number, LocalJob>()
  #metrics = false
  #negotiated?: Capabilities
  #requested = false
  restart = false

  requestRestart(): void {
    if (!this.#ready || this.#active.size || !this.#negotiated?.['runtime.drain']) { return }
    this.#requested = true
    this.#send({ type: 'drain' })
  }
  #manifest?: { project: string; token: string; files: Array<Entry> }
  #fatal = false
  #events = Promise.resolve()

  constructor(private readonly auth: Credentials, private readonly profile: Profile, private readonly runner: Runner) {}

  disconnect(): void { this.#socket?.close(1000, 'Reconnecting') }

  async run(signal: AbortSignal): Promise<void> {
    let delay = 500
    let lastConnection = Date.now()
    while (!signal.aborted && !this.#fatal && !this.restart) {
      const connected = await this.#connect(signal)
      if (this.restart) { break }
      if (connected) { delay = 500; lastConnection = Date.now() }
      if (this.#fatal || Date.now() - lastConnection > 120_000) { await this.#release(false) }
      if (this.#fatal) { throw new Error('Connection revoked or replaced. Check the node pairing.') }
      if (!signal.aborted) { await Bun.sleep(delay + Math.random() * delay / 4) }
      delay = Math.min(delay * 2, 15_000)
    }
    await this.#events
    await this.#release(true)
  }

  #connect(signal: AbortSignal): Promise<boolean> {
    const url = this.auth.origin.replace(/^http/, 'ws') + '/api/node/connect'
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${this.auth.token}` } })
    this.#socket = ws
    this.#ready = false
    this.#requested = false
    let lastPong = Date.now()
    return new Promise<boolean>((resolve) => {
      const close = () => { ws.close(1000) }
      let monitor: Monitor | undefined
      let sampling = false
      let nextIdle = 0
      const sample = async () => {
        if (sampling || !this.#metrics || !this.#ready) { return }
        const capabilities = this.#negotiated
        if (!this.#active.size && (!capabilities?.['metrics.system'] || Date.now() < nextIdle)) { return }
        sampling = true
        try {
          monitor ??= new Monitor()
          const tasks = Array.from(this.#active.values()).flatMap(job => job.runner.monitored ?? [])
          const sample = await monitor.sample(tasks, this.profile.executor === 'docker')
          if (!sample || this.#socket !== ws) { return }
          if (!capabilities) { this.#send({ type: 'metrics', sample }); return }
          if (capabilities['metrics.system']) {
            this.#send({ type: 'telemetry', scope: 'node', values: {
              'cpu.percent': sample.cpu, 'cpu.cores': sample.cores, 'memory.used_bytes': sample.used, 'memory.total_bytes': sample.total,
            } })
            nextIdle = Date.now() + 60_000
          }
          if (capabilities['metrics.process']) {
            for (const task of sample.tasks) {
              this.#send({ type: 'telemetry', scope: 'job', jobId: task.jobId,
                values: { 'cpu.percent': task.cpu, 'memory.used_bytes': task.used } })
            }
          }
        } finally { sampling = false }
      }
      const accounting = setInterval(() => { void sample().catch(() => {}) }, 2000)
      const timer = setInterval(() => {
        if (Date.now() - lastPong > 50_000) { close() }
        else if (ws.readyState === WebSocket.OPEN) { ws.send('ping') }
      }, 20_000)
      signal.addEventListener('abort', close, { once: true })
      ws.onopen = () => { this.#send({ type: 'hello', profile: this.profile, manifest: true, batch: true }) }
      ws.onmessage = (event) => {
        if (event.data === 'pong') { lastPong = Date.now(); return }
        if (typeof event.data !== 'string') { close(); return }
        const frame = event.data
        this.#events = this.#events.then(async () => {
          if (ws !== this.#socket) { return }
          const message: unknown = JSON.parse(frame)
          if (!isMessage(message)) { throw new Error('Invalid relay message') }
          await this.#receive(message)
        }).catch(close)
      }
      ws.onerror = close
      ws.onclose = (event) => {
        clearInterval(timer)
        clearInterval(accounting)
        signal.removeEventListener('abort', close)
        if (event.code === 4001 || event.code === 4003) { this.#fatal = true }
        this.#socket = undefined
        resolve(this.#ready)
        this.#ready = false
      }
    })
  }

  #send(message: MachineMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN && (message.type === 'hello' || this.#ready)) {
      this.#socket.send(JSON.stringify(message))
    }
  }

  async #release(leaveRunning: boolean): Promise<void> {
    const slots = new Set(this.#active.keys())
    if (!leaveRunning) { for (const slot of await this.runner.savedSlots()) { slots.add(slot) } }
    await Promise.all(Array.from(slots, slot => this.#releaseSlot(slot, leaveRunning)))
  }

  async #releaseSlot(slot: number, leaveRunning = false): Promise<void> {
    const job = this.#active.get(slot)
    if (job) {
      this.#active.delete(slot)
      job.stop.abort(leaveRunning ? detach : undefined)
      job.pending?.reject(new Error('Job detached'))
      await job.done
    }
    if (!leaveRunning) { await this.runner.forSlot(slot).clean() }
  }

  #exchange(job: LocalJob, operation: Operation): Promise<string | undefined> {
    if (this.#active.get(job.slot) !== job || (job.stop.signal.aborted && operation.type !== 'fail')) {
      return Promise.reject(new Error('Job ended'))
    }
    const call = { ...operation, jobId: job.jobId, seq: ++job.seq }
    return new Promise((resolve, reject) => {
      job.pending = { call, resolve, reject }
      this.#send(call)
    })
  }

  #start(slot: number, jobId: string, seq: number, stopping: boolean, launch?: Launch): void {
    const job: LocalJob = { runner: this.runner.forSlot(slot), slot, jobId, seq, stop: new AbortController(), done: Promise.resolve() }
    this.#active.set(slot, job)
    if (stopping) { job.stop.abort() }
    job.done = job.runner.execute(jobId, launch, (op) => this.#exchange(job, op), job.stop.signal)
      .finally(() => { if (job === this.#active.get(slot)) { this.#active.delete(slot) } })
  }

  #stop(job: LocalJob): void {
    if (job.stop.signal.aborted) { return }
    job.stop.abort()
    job.pending?.reject(new Error('Job stopped'))
  }

  // Cache only the last cloud input, never the working directory or job credentials.
  #expand(launch: Launch): Launch {
    const { manifest, project } = launch
    if (!manifest) { return launch }
    let { files } = launch
    if (manifest.removed !== undefined) {
      const prior = this.#manifest
      if (!prior || prior.token !== manifest.base || prior.project !== project) { throw new Error('Unknown manifest base') }
      const entries = new Map(prior.files.map(file => [file.path, file]))
      for (const path of manifest.removed) { entries.delete(path) }
      for (const file of files) { entries.set(file.path, file) }
      files = [...entries.values()]
    }
    this.#manifest = { project, token: manifest.token, files }
    return { ...launch, files }
  }

  async #receive(message: RelayMessage): Promise<void> {
    if (message.type === 'welcome') {
      this.#ready = true
      this.#negotiated = message.capabilities
      this.#metrics = message.assignments !== undefined
      const assignments = message.assignments ?? (message.active ? [message.active] : [])
      // A restart can leave sparse receipts above a newly configured limit.
      const assigned = new Map(assignments.map(item => [item.slot ?? 0, item]))
      const slots = new Set([...assigned.keys(), ...this.#active.keys(), ...await this.runner.savedSlots()])
      await Promise.all(Array.from(slots, async slot => {
        if (!Number.isSafeInteger(slot) || slot < 0) { throw new Error('Invalid slot') }
        const active = assigned.get(slot)
        const job = this.#active.get(slot)
        if (!active) { await this.#releaseSlot(slot); return }
        if (active.jobId === job?.jobId) {
          if (active.stopping && job.pending?.call.type !== 'fail') { this.#stop(job) }
          else if (job.pending) { this.#send(job.pending.call) }
        } else {
          if (job) { await this.#releaseSlot(slot) }
          this.#start(slot, active.jobId, active.seq, active.stopping)
        }
      }))
      return
    }
    if (!this.#ready) { throw new Error('Not ready') }
    if (message.type === 'drained') {
      if (!this.#requested || this.#active.size) { throw new Error('Unexpected update acknowledgement') }
      this.restart = true
      this.disconnect()
      return
    }
    if (message.type === 'launch') {
      if (message.task && (message.task.kind !== 'exec' || message.task.version !== 1
        || !matches(this.#negotiated ?? {}, message.task.requires ?? {}))) { throw new Error('Unsupported task') }
      const slot = message.slot ?? 0
      if (!Number.isSafeInteger(slot) || slot < 0 || slot >= slotLimit(this.profile.slots)) { throw new Error('Invalid slot') }
      const job = this.#active.get(slot)
      if (job?.jobId === message.jobId) { return }
      if (job) { await this.#releaseSlot(slot) }
      this.#start(slot, message.jobId, 0, false, this.#expand(message))
      return
    }
    if (message.type === 'volume') {
      try {
        if ((this.#active.size && message.request.op !== 'read') || message.request.nodeId !== this.auth.nodeId) { throw new Error('Node busy') }
        const bytes = await this.runner.storage.transfer(message.request)
        this.#send({ type: 'volumeResult', id: message.id, data: encode(bytes) })
      } catch { this.#send({ type: 'volumeResult', id: message.id, error: 'Volume request failed' }) }
      return
    }
    const job = Array.from(this.#active.values()).find(item => item.jobId === message.jobId)
    if (!job) { return }
    if (message.type === 'stop') { this.#stop(job); return }
    const pending = job.pending
    if (pending?.call.seq !== message.seq) { return }
    job.pending = undefined
    if (message.error) { pending.reject(new Error('Relay rejected frame')) }
    else { pending.resolve(message.data) }
  }
}
