import { encode } from '../../relay/src/wire'
import type { Call, Launch, MachineMessage, Operation, Profile, RelayMessage } from '../../relay/src/wire'
import type { Credentials } from './config'
import { detach } from './runner'
import type { Runner } from './runner'

function isMessage(message: unknown): message is RelayMessage {
  return !!message && typeof message === 'object' && 'type' in message && typeof message.type === 'string'
    && ['welcome', 'launch', 'reply', 'stop', 'volume'].includes(message.type)
}

type Pending = { call: Call; resolve: (data?: string) => void; reject: (err: Error) => void }
type LocalJob = {
  jobId: string
  seq: number
  stop: AbortController
  pending?: Pending
  done: Promise<void>
}

export class NodeClient {
  #socket?: WebSocket
  #ready = false
  #active?: LocalJob
  #fatal = false
  #events = Promise.resolve()

  constructor(private readonly auth: Credentials, private readonly profile: Profile, private readonly runner: Runner) {}

  disconnect(): void { this.#socket?.close(1000, 'Reconnecting') }

  async run(signal: AbortSignal): Promise<void> {
    let delay = 500
    let lastConnection = Date.now()
    while (!signal.aborted && !this.#fatal) {
      const connected = await this.#connect(signal)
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
    let lastPong = Date.now()
    return new Promise<boolean>((resolve) => {
      const close = () => { ws.close(1000) }
      const timer = setInterval(() => {
        if (Date.now() - lastPong > 50_000) { close() }
        else if (ws.readyState === WebSocket.OPEN) { ws.send('ping') }
      }, 20_000)
      signal.addEventListener('abort', close, { once: true })
      ws.onopen = () => { this.#send({ type: 'hello', profile: this.profile }) }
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
    const job = this.#active
    if (job) {
      this.#active = undefined
      job.stop.abort(leaveRunning ? detach : undefined)
      job.pending?.reject(new Error('Job detached'))
      await job.done
    }
    if (!leaveRunning) { await this.runner.clean() }
  }

  #exchange(job: LocalJob, operation: Operation): Promise<string | undefined> {
    if (this.#active !== job || (job.stop.signal.aborted && operation.type !== 'fail')) {
      return Promise.reject(new Error('Job ended'))
    }
    const call = { ...operation, jobId: job.jobId, seq: ++job.seq }
    return new Promise((resolve, reject) => {
      job.pending = { call, resolve, reject }
      this.#send(call)
    })
  }

  #start(jobId: string, seq: number, stopping: boolean, launch?: Launch): void {
    const job: LocalJob = { jobId, seq, stop: new AbortController(), done: Promise.resolve() }
    this.#active = job
    if (stopping) { job.stop.abort() }
    job.done = this.runner.execute(jobId, launch, (op) => this.#exchange(job, op), job.stop.signal)
      .finally(() => { if (job === this.#active) { this.#active = undefined } })
  }

  #stop(job: LocalJob): void {
    if (job.stop.signal.aborted) { return }
    job.stop.abort()
    job.pending?.reject(new Error('Job stopped'))
  }

  async #receive(message: RelayMessage): Promise<void> {
    const job = this.#active
    if (message.type === 'welcome') {
      this.#ready = true
      const active = message.active
      if (!active) { await this.#release(false); return }
      if (active.jobId === job?.jobId) {
        if (active.stopping && job.pending?.call.type !== 'fail') { this.#stop(job) }
        else if (job.pending) { this.#send(job.pending.call) }
      } else {
        if (job) { await this.#release(false) }
        this.#start(active.jobId, active.seq, active.stopping)
      }
      return
    }
    if (!this.#ready) { throw new Error('Not ready') }
    if (message.type === 'launch') {
      if (job?.jobId === message.jobId) { return }
      if (job) { await this.#release(false) }
      this.#start(message.jobId, 0, false, message)
      return
    }
    if (message.type === 'volume') {
      try {
        if ((job && message.request.op !== 'read') || message.request.nodeId !== this.auth.nodeId) { throw new Error('Node busy') }
        const bytes = await this.runner.storage.transfer(message.request)
        this.#send({ type: 'volumeResult', id: message.id, data: encode(bytes) })
      } catch { this.#send({ type: 'volumeResult', id: message.id, error: 'Volume request failed' }) }
      return
    }
    if (!job || job.jobId !== message.jobId) { return }
    if (message.type === 'stop') { this.#stop(job); return }
    const pending = job.pending
    if (pending?.call.seq !== message.seq) { return }
    job.pending = undefined
    if (message.error) { pending.reject(new Error('Relay rejected frame')) }
    else { pending.resolve(message.data) }
  }
}
