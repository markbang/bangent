import type { SessionResult } from '@bangent/protocol'
import { LiveSession } from './live-session';
import type { LiveSessionStart } from './live-session';
import type { FollowUps } from '../follow-ups/store'
import type { ProjectBrief } from '../projects/project-brief'

export type HostSpec = { cwd: string; sessionFile?: string; brief?: ProjectBrief | undefined; followUps?: FollowUps }

export interface SessionHostsOptions {
  /** The parts of a start every session shares: the agent directory, the host's extensions and model, redaction. */
  start: (spec: HostSpec, sessionId: () => string) => Omit<LiveSessionStart, 'cwd' | 'sessionFile'>
  /**
   * The state of the files Pi reads only when it starts, for a session in `cwd`. A session whose idle Pi started on other
   * files gets a new Pi, on the same session file, the next time it is used: a running Pi does not read them again.
   */
  version?: (cwd: string) => string
  /** A Pi that nobody watches and that does nothing is closed after this long. */
  idleMs?: number
  log?: (line: string) => void
}

type RunListener = (id: string, running: boolean, result?: SessionResult) => void

type Host = { live: LiveSession; version: string; identity: { id: string } }

/** One Pi per bangent session that is in use, started on demand and closed when idle. */
export class SessionHosts {
  readonly #options: SessionHostsOptions
  readonly #hosts = new Map<string, Host>()
  readonly #starting = new Map<string, Promise<LiveSession>>()
  readonly #sweeper: ReturnType<typeof setInterval>
  readonly #runListeners = new Set<RunListener>()
  onActivityChange?: (id: string) => void
  readonly #spentListeners = new Set<(id: string, live: LiveSession) => void>()
  #closed = false

  constructor(options: SessionHostsOptions) {
    this.#options = options
    const idleMs = options.idleMs ?? 10 * 60_000
    this.#sweeper = setInterval(() => void this.sweep(), Math.min(idleMs, 60_000))
    this.#sweeper.unref()
  }

  /** Calls `listener` when Pi starts or settles a run in any session, with the session's current id. */
  onRun(listener: RunListener): () => void {
    this.#runListeners.add(listener)
    return () => this.#runListeners.delete(listener)
  }

  /**
   * Calls `listener` whenever a session's Pi may have written new usage: a run settled, a compaction ended, or the Pi is about
   * to close, which covers a session that is deleted or stopped in the middle of a run.
   */
  onSpent(listener: (id: string, live: LiveSession) => void): () => void {
    this.#spentListeners.add(listener)
    return () => this.#spentListeners.delete(listener)
  }

  /** The session's Pi, if one is up. */
  get(id: string): LiveSession | undefined {
    const host = this.#hosts.get(id)
    return host && !host.live.exited ? host.live : undefined
  }

  unavailableForDeletion(id: string): boolean {
    return this.#starting.has(id) || !!this.get(id)?.busy
  }

  /** The session's Pi, started if it is not up, or started again if it is idle on configuration files that changed since. */
  async ensure(id: string, spec: HostSpec): Promise<LiveSession> {
    if (this.#closed) {throw new Error('the server is shutting down')}
    const starting = this.#starting.get(id)
    if (starting) {return starting}
    const host = this.#hosts.get(id)
    if (host && !host.live.exited) {
      if (host.live.busy || this.#version(host.live.cwd) === host.version) {return host.live}
      this.#options.log?.(`bangent: Pi's files changed; restarting the idle Pi of session ${id}`)
    }
    const next = this.#start(id, spec, host?.live)
    this.#starting.set(id, next)
    try {
      return await next
    } finally {
      this.#starting.delete(id)
    }
  }

  /** The Pi of `from` now runs `to`'s session, as after a fork; `from` gets a new Pi when it is next used. */
  move(from: string, to: string): void {
    const host = this.#hosts.get(from)
    if (!host) {return}
    this.#hosts.delete(from)
    host.identity.id = to
    this.#hosts.set(to, host)
    host.live.moved(to)
  }

  async stop(id: string): Promise<void> {
    const host = this.#hosts.get(id)
    this.#hosts.delete(id)
    if (host) {this.#spent(id, host.live)}
    await host?.live.close()
  }

  /** Closes every Pi that has been idle for `idleMs`. */
  async sweep(now = Date.now()): Promise<void> {
    const idleMs = this.#options.idleMs ?? 10 * 60_000
    const idle = [...this.#hosts].filter(([id, host]) => host.live.exited || (!this.#starting.has(id) && host.live.idleFor(now) >= idleMs))
    await Promise.all(idle.map(([id]) => this.stop(id)))
  }

  get waiting(): Array<string> {
    return [...this.#hosts].flatMap(([id, { live }]) => !live.exited && live.view.dialogs.length ? [id] : [])
  }

  get running(): Array<string> {
    return [...this.#hosts].flatMap(([id, host]) => host.live.view.running ? [id] : [])
  }

  async close(): Promise<void> {
    this.#closed = true
    clearInterval(this.#sweeper)
    await Promise.allSettled(this.#starting.values())
    await Promise.all([...this.#hosts.keys()].map((id) => this.stop(id)))
  }

  /**
   * For a process that is about to exit: closes every idle Pi, and leaves a running one as it is, unstopped, so its run is still
   * in flight for the next process to pick up (ADR 0020). Stopping it would end the run as Stop does.
   */
  async suspend(): Promise<void> {
    this.#closed = true
    clearInterval(this.#sweeper)
    await Promise.allSettled(this.#starting.values())
    const idle = [...this.#hosts].flatMap(([id, host]) => host.live.busy ? [] : [id])
    await Promise.all(idle.map((id) => this.stop(id)))
  }

  #spent(id: string, live: LiveSession): void {
    for (const listener of this.#spentListeners) {listener(id, live)}
  }

  #version(cwd: string): string {
    return this.#options.version?.(cwd) ?? ''
  }

  async #start(id: string, spec: HostSpec, previous: LiveSession | undefined): Promise<LiveSession> {
    if (previous) {
      this.#hosts.delete(id)
      await previous.close()
    }
    const version = this.#version(spec.cwd)
    const sessionFile = previous?.sessionFile || spec.sessionFile
    const identity = { id }
    const onRun: LiveSessionStart['onRun'] = (running, result) => {
      for (const listener of this.#runListeners) {listener(identity.id, running, result)}
    }
    const onSpent = () => this.#spent(identity.id, live)
    const live: LiveSession = await LiveSession.start({ ...this.#options.start(spec, () => identity.id), cwd: spec.cwd, ...(sessionFile && { sessionFile }), onRun, onSpent })
    live.onActivityChange = () => this.onActivityChange?.(identity.id)
    this.#hosts.set(id, { live, version, identity })
    void live.ended.then(() => {
      if (this.#hosts.get(identity.id)?.live === live && !this.#starting.has(identity.id)) {this.#hosts.delete(identity.id)}
    })
    return live
  }
}
