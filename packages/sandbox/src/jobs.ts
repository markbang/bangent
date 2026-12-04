import { createLocalBashOperations } from '@earendil-works/pi-coding-agent'
import type { ExecFrame, ExecRequest, SandboxError } from './wire'

type Final = Exclude<ExecFrame, { out: string }>

type Job = {
  /** Output kept, oldest first; `dropped` bytes before it were discarded to stay under `maxOutputBytes`. */
  chunks: Array<Buffer>
  kept: number
  dropped: number
  final: Final | undefined
  finishedAt: number
  touchedAt: number
  touchedSeq: number
  abort: AbortController
  listeners: Set<(frame: ExecFrame) => void>
  done: Promise<void>
}

export interface JobsOptions {
  env: Record<string, string | undefined>
  /** How long a finished job's output stays for an agent that comes back for it. Default 1 hour. */
  keepMs?: number
  /** Output kept per job; older output is dropped first. Default 16 MiB. */
  maxOutputBytes?: number
  /** Total output kept across all finished jobs before the oldest finished jobs are evicted. Default 128 MiB. */
  maxTotalOutputBytes?: number
  now?: () => number
}

/**
 * Commands that outlive the request that started them (ADR 0020). A job is named by its caller, the agent uses the session
 * and tool call ids, so an agent that restarts finds the same job, reads its output from the start and gets its exit. Only an
 * explicit kill stops one; a dropped connection only stops the reading.
 */
export class Jobs {
  readonly #jobs = new Map<string, Job>()
  readonly #shell = createLocalBashOperations()
  readonly #env: Record<string, string | undefined>
  readonly #keepMs: number
  readonly #maxOutputBytes: number
  readonly #maxTotalOutputBytes: number
  readonly #now: () => number
  #totalKept = 0
  #accessSeq = 0
  #closed = false

  constructor({
    env,
    keepMs = 60 * 60_000,
    maxOutputBytes = 16 * 1024 * 1024,
    maxTotalOutputBytes = 128 * 1024 * 1024,
    now = Date.now,
  }: JobsOptions) {
    this.#env = env
    this.#keepMs = keepMs
    this.#maxOutputBytes = maxOutputBytes
    this.#maxTotalOutputBytes = maxTotalOutputBytes
    this.#now = now
  }

  has(id: string): boolean {
    return this.#jobs.has(id)
  }

  /** Starts the job unless one with this id exists; either way the job is then read with `follow`. */
  start(id: string, request: ExecRequest): void {
    if (this.#jobs.has(id)) {return}
    const abort = new AbortController()
    const job: Job = {
      chunks: [],
      kept: 0,
      dropped: 0,
      final: undefined,
      finishedAt: 0,
      touchedAt: 0,
      touchedSeq: 0,
      abort,
      listeners: new Set(),
      done: Promise.resolve(),
    }
    this.#jobs.set(id, job)
    if (this.#closed) {
      this.#finish(job, { error: { message: 'sandbox is shutting down', code: 'ESHUTDOWN' } })
      return
    }
    const env = Object.fromEntries(Object.entries({ ...this.#env, ...request.env }).filter((entry): entry is [string, string] => entry[1] !== undefined))
    job.done = this.#shell
      .exec(request.command, request.cwd, {
        onData: (data) => this.#append(job, Buffer.from(data)),
        signal: job.abort.signal,
        ...(request.timeout !== undefined && { timeout: request.timeout }),
        env,
      })
      .then(
        ({ exitCode }) => this.#finish(job, { exit: exitCode }),
        (error: unknown) => this.#finish(job, { error: errorOf(error) }),
      )
  }

  /**
   * Sends the job's output from byte `from` (0, the start, when an agent comes back), then everything as it comes, then its end.
   * Returns a function that stops following; the job goes on.
   */
  follow(id: string, from: number, send: (frame: ExecFrame) => void): () => void {
    const job = this.#jobs.get(id)
    if (!job) {
      send({ error: { message: `No job ${id} in the sandbox: it ended too long ago, or the sandbox restarted since.`, code: 'ENOJOB' } })
      return () => {}
    }
    if (job.final) {
      job.touchedAt = this.#now()
      job.touchedSeq = ++this.#accessSeq
    }
    let at = job.dropped
    const backlog: Array<Buffer> = []
    for (const chunk of job.chunks) {
      const end = at + chunk.length
      if (end > from) {backlog.push(at >= from ? chunk : chunk.subarray(from - at))}
      at = end
    }
    if (backlog.length > 0) {send({ out: Buffer.concat(backlog).toString('base64') })}
    if (job.final) {
      send(job.final)
      return () => {}
    }
    job.listeners.add(send)
    return () => job.listeners.delete(send)
  }

  kill(id: string): boolean {
    const job = this.#jobs.get(id)
    if (!job || job.final) {return false}
    job.abort.abort()
    return true
  }

  /** Aborts every running job. */
  killAll(): void {
    for (const job of this.#jobs.values()) {
      if (!job.final) {job.abort.abort()}
    }
  }

  /** Stops accepting new jobs, aborts running jobs, and waits for them to exit. */
  async close(): Promise<void> {
    this.#closed = true
    const running: Array<Promise<void>> = []
    for (const job of this.#jobs.values()) {
      if (!job.final) {
        job.abort.abort()
        running.push(job.done)
      }
    }
    if (running.length > 0) {await Promise.allSettled(running)}
  }

  /** Forgets finished jobs older than `keepMs` and trims least-recently-used finished jobs over `maxTotalOutputBytes`. */
  sweep(): void {
    const now = this.#now()
    for (const [id, job] of this.#jobs) {
      if (job.final && now - job.finishedAt > this.#keepMs) { this.#delete(id, job) }
    }
    this.#trimFinished()
  }

  #delete(id: string, job: Job): void {
    if (this.#jobs.delete(id)) {
      this.#totalKept -= job.kept
    }
  }

  #trimFinished(): void {
    if (this.#totalKept <= this.#maxTotalOutputBytes) {return}
    const finished: Array<[string, Job]> = []
    for (const entry of this.#jobs) {
      if (entry[1].final) {finished.push(entry)}
    }
    if (finished.length === 0) {return}
    finished.sort((a, b) => a[1].touchedAt - b[1].touchedAt || a[1].touchedSeq - b[1].touchedSeq)
    for (const [id, job] of finished) {
      if (this.#totalKept <= this.#maxTotalOutputBytes) {break}
      this.#delete(id, job)
    }
  }

  #append(job: Job, chunk: Buffer): void {
    job.chunks.push(chunk)
    job.kept += chunk.length
    this.#totalKept += chunk.length
    while (job.kept > this.#maxOutputBytes && job.chunks.length > 1) {
      const oldest = job.chunks.shift()
      if (!oldest) { break }
      job.kept -= oldest.length
      this.#totalKept -= oldest.length
      job.dropped += oldest.length
    }
    if (this.#totalKept > this.#maxTotalOutputBytes) {this.#trimFinished()}
    const frame: ExecFrame = { out: chunk.toString('base64') }
    for (const listener of job.listeners) {listener(frame)}
  }

  #finish(job: Job, final: Final): void {
    const now = this.#now()
    job.final = final
    job.finishedAt = now
    job.touchedAt = now
    job.touchedSeq = ++this.#accessSeq
    for (const listener of job.listeners) {listener(final)}
    job.listeners.clear()
    this.#trimFinished()
  }
}

export function errorOf(error: unknown): SandboxError {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return { message: error.message, ...(typeof code === 'string' && { code }) }
  }
  return { message: String(error) }
}
