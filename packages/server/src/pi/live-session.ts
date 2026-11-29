import {
  type AgentMessage,
  applyRecord,
  createSessionView,
  formatCursor,
  type ImageContent,
  isDialog,
  type ModelRef,
  type PiCommandInfo,
  type PiStateInfo,
  type SessionRecord,
  type SessionView,
  type UiAnswer,
} from '@bangent/protocol'
import type { PiLaunch, PiProcess } from './process'
import { spawnPi } from './process'
import type { PiRecord } from './rpc'

/** `get_state` data, as much of it as bangent reads (`pi docs/rpc-commands.md` §get_state). */
type PiState = {
  model?: { provider: string; id: string }
  thinkingLevel?: string
  sessionName?: string
  sessionFile?: string
  sessionId: string
  autoCompactionEnabled?: boolean
}

export type BufferedRecord = { seq: number; record: SessionRecord }

export type Listener = (entry: BufferedRecord) => void

export interface LiveSessionStart {
  cwd: string
  /** The Pi session to resume (`--session`); Pi creates it there when the file does not exist yet. None starts a new one. */
  sessionFile?: string
  launch: PiLaunch
  env: Record<string, string>
  /** Removes secrets from text bangent composes from Pi's stderr. */
  redact?: (text: string) => string
  startTimeoutMs?: number
}

const bufferLimit = 5_000

const stateInfo = (state: PiState): PiStateInfo => ({
  ...(state.model && { model: { provider: state.model.provider, id: state.model.id } }),
  ...(state.thinkingLevel !== undefined && { thinkingLevel: state.thinkingLevel }),
  ...(state.sessionName !== undefined && { sessionName: state.sessionName }),
  ...(state.autoCompactionEnabled !== undefined && { autoCompactionEnabled: state.autoCompactionEnabled }),
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export class LiveSessionError extends Error {
  constructor(
    readonly code: 'busy' | 'dialog-not-found' | 'refused',
    text: string,
  ) {
    super(text)
  }
}

/**
 * One `pi --mode rpc` process and what its records add up to. Every record gets a sequence number; the view folded from them
 * and the last `bufferLimit` records let a client start at any point and follow on without a gap. A run belongs to Pi, not to
 * a request: it goes on whether or not anyone is watching.
 */
export class LiveSession {
  readonly epoch = crypto.randomUUID().replaceAll('-', '')
  readonly cwd: string
  readonly ended: Promise<void>
  sessionFile: string
  sessionId: string
  #view: SessionView = createSessionView({ host: { status: 'starting' } })
  #seq = 0
  #buffer: BufferedRecord[] = []
  readonly #listeners = new Set<Listener>()
  readonly #process: PiProcess
  readonly #redact: (text: string) => string
  readonly #dialogTimers = new Map<string, ReturnType<typeof setTimeout>>()
  #bash = false
  #closing = false
  #lastActive = Date.now()

  private constructor({ cwd, sessionFile, launch, env, redact = (text) => text }: LiveSessionStart) {
    this.cwd = cwd
    this.sessionFile = sessionFile ?? ''
    this.sessionId = ''
    this.#redact = redact
    const args = [...launch.args, ...(sessionFile ? ['--session', sessionFile] : [])]
    this.#process = spawnPi({ cwd, args, env, onRecord: (record) => this.#receive(record) })
    this.ended = this.#process.exited.then((how) => {
      for (const timer of this.#dialogTimers.values()) clearTimeout(timer)
      const error = this.#closing ? undefined : this.#redact(`Pi exited (${how})${this.#stderrTail() ? `: ${this.#stderrTail()}` : ''}`)
      this.#push({ type: 'bangent_host', status: 'exited', ...(error !== undefined && { error }) })
    })
  }

  /** Starts Pi in `cwd` and waits until it has answered `get_state` and `get_messages`. */
  static async start(start: LiveSessionStart): Promise<LiveSession> {
    const live = new LiveSession(start)
    try {
      const state = await live.#process.rpc.request<PiState>({ type: 'get_state' }, { timeoutMs: start.startTimeoutMs ?? 60_000 })
      const { messages } = await live.#process.rpc.request<{ messages: AgentMessage[] }>({ type: 'get_messages' })
      live.sessionFile = state.sessionFile ?? live.sessionFile
      live.sessionId = state.sessionId
      live.#push({ type: 'bangent_state', state: stateInfo(state) })
      live.#push({ type: 'bangent_messages', messages })
      live.#push({ type: 'bangent_host', status: 'running' })
      return live
    } catch (error) {
      live.#closing = true
      await live.#process.close(1_000)
      const tail = live.#stderrTail()
      throw new Error(live.#redact(`Pi did not start in ${start.cwd}: ${message(error)}${tail && !message(error).includes(tail) ? `: ${tail}` : ''}`))
    }
  }

  get view(): SessionView {
    return this.#view
  }

  get cursor(): string {
    return formatCursor({ epoch: this.epoch, seq: this.#seq })
  }

  get exited(): boolean {
    return this.#view.host.status === 'exited'
  }

  /** Pi is working or waiting on the user: answering, running a `!` command, compacting, or showing a dialog. */
  get busy(): boolean {
    return this.#view.running || this.#bash || this.#view.compacting !== null || this.#view.dialogs.length > 0
  }

  /** Milliseconds since anything happened or anyone watched, while nothing does. 0 while busy or watched. */
  idleFor(now = Date.now()): number {
    return this.busy || this.#listeners.size > 0 ? 0 : now - this.#lastActive
  }

  /** The records after `seq`, or `reset` when they are no longer all here. */
  since(seq: number): BufferedRecord[] | 'reset' {
    if (seq > this.#seq) return 'reset'
    const first = this.#buffer[0]?.seq ?? this.#seq + 1
    if (seq < first - 1) return 'reset'
    return this.#buffer.filter((entry) => entry.seq > seq)
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener)
    this.#lastActive = Date.now()
    return () => {
      this.#listeners.delete(listener)
      this.#lastActive = Date.now()
    }
  }

  /** `behavior` defaults to `steer` while Pi is answering, as Enter does in the CLI. */
  async prompt(text: string, images: ImageContent[] = [], behavior?: 'steer' | 'followUp'): Promise<'started' | 'queued' | 'handled'> {
    const streamingBehavior = behavior ?? (this.#view.running ? 'steer' : undefined)
    const data = await this.#request<{ disposition: 'started' | 'queued' | 'handled' }>(
      { type: 'prompt', message: text, ...(images.length > 0 && { images }), ...(streamingBehavior && { streamingBehavior }) },
      0,
    )
    return data.disposition
  }

  /** Starts a `!` command; its output streams as records and lands in the conversation when it ends. */
  bash(command: string, excludeFromContext = false): void {
    if (this.#bash) throw new LiveSessionError('busy', 'A command is already running in this session; stop it or wait for it.')
    this.#bash = true
    const id = crypto.randomUUID()
    this.#push({ type: 'bangent_bash', id, command, done: false })
    void this.#process.rpc
      .request({ type: 'bash', command, ...(excludeFromContext && { excludeFromContext }) }, { timeoutMs: 0 })
      .then(() => this.#refreshMessages())
      .catch((error: unknown) => this.#push({ type: 'bangent_error', message: `! ${command}: ${message(error)}` }))
      .finally(() => {
        this.#bash = false
        this.#push({ type: 'bangent_bash', id, command, done: true })
      })
  }

  /** Stops the running answer, retry or `!` command. Pi acknowledges an abort once the run has settled. */
  async abort(): Promise<void> {
    const rpc = this.#process.rpc
    const stops = [rpc.request({ type: 'abort' }, { timeoutMs: 10_000 }), ...(this.#bash ? [rpc.request({ type: 'abort_bash' })] : []), ...(this.#view.retry ? [rpc.request({ type: 'abort_retry' })] : [])]
    await Promise.allSettled(stops)
  }

  async setModel(model: ModelRef): Promise<PiStateInfo> {
    await this.#request({ type: 'set_model', provider: model.provider, modelId: model.id })
    return this.#refreshState()
  }

  async setThinkingLevel(level: string): Promise<PiStateInfo> {
    await this.#request({ type: 'set_thinking_level', level })
    return this.#refreshState()
  }

  async models(): Promise<{ models: ModelRef[]; thinkingLevels: string[] }> {
    const [{ models }, { levels }] = await Promise.all([
      this.#request<{ models: { provider: string; id: string }[] }>({ type: 'get_available_models' }),
      this.#request<{ levels: string[] }>({ type: 'get_available_thinking_levels' }),
    ])
    return { models: models.map(({ provider, id }) => ({ provider, id })), thinkingLevels: levels }
  }

  async commands(): Promise<PiCommandInfo[]> {
    const { commands } = await this.#request<{ commands: PiCommandInfo[] }>({ type: 'get_commands' })
    return commands.map(({ name, description, source }) => ({ name, source, ...(description !== undefined && { description }) }))
  }

  /** Compacts in the background; its records say when it is done, and the conversation is read again then. */
  compact(instructions?: string): void {
    void this.#process.rpc
      .request({ type: 'compact', ...(instructions && { customInstructions: instructions }) }, { timeoutMs: 0 })
      .catch((error: unknown) => this.#push({ type: 'bangent_error', message: `Compaction failed: ${message(error)}` }))
  }

  async forkPoints(): Promise<{ entryId: string; text: string }[]> {
    return (await this.#request<{ messages: { entryId: string; text: string }[] }>({ type: 'get_fork_messages' })).messages
  }

  /**
   * Pi's `fork` and `clone` move this process to a new session file, as `/fork` and `/clone` do in the CLI; the old file stays
   * as it was. Resolves with the new file, and the forked prompt's text for `fork`; undefined if an extension cancelled it.
   */
  async branch(how: { fork: string } | 'clone'): Promise<{ sessionFile: string; text?: string } | undefined> {
    if (this.busy) throw new LiveSessionError('busy', 'Pi is busy in this session; wait for it or stop it first.')
    const answer = await this.#request<{ cancelled: boolean; text?: string }>(how === 'clone' ? { type: 'clone' } : { type: 'fork', entryId: how.fork })
    if (answer.cancelled) return undefined
    const state = await this.#request<PiState>({ type: 'get_state' })
    this.sessionFile = state.sessionFile ?? this.sessionFile
    this.sessionId = state.sessionId
    this.#push({ type: 'bangent_state', state: stateInfo(state) })
    await this.#refreshMessages()
    return { sessionFile: this.sessionFile, ...(answer.text !== undefined && { text: answer.text }) }
  }

  /** Answers an open dialog. False if no such dialog is open: it was answered already or ran out of time. */
  answer(id: string, answer: UiAnswer): boolean {
    if (!this.#view.dialogs.some((dialog) => dialog.id === id)) return false
    this.#process.rpc.send({ type: 'extension_ui_response', id, ...answer })
    this.#closeDialog(id)
    return true
  }

  /** Tells every follower the session moved, as after a fork. */
  moved(sessionId: string): void {
    this.#push({ type: 'bangent_moved', sessionId })
  }

  async close(timeoutMs?: number): Promise<void> {
    this.#closing = true
    await this.#process.close(timeoutMs)
    await this.ended
  }

  #stderrTail(): string {
    return this.#process.stderr().trim().split('\n').slice(-3).join(' ').trim()
  }

  #request<T = unknown>(command: { type: string; [key: string]: unknown }, timeoutMs = 30_000): Promise<T> {
    return this.#process.rpc.request<T>(command, { timeoutMs }).catch((error: unknown) => {
      throw new LiveSessionError('refused', message(error))
    })
  }

  async #refreshState(): Promise<PiStateInfo> {
    const state = stateInfo(await this.#request<PiState>({ type: 'get_state' }))
    this.#push({ type: 'bangent_state', state })
    return this.#view.state
  }

  async #refreshMessages(): Promise<void> {
    const { messages } = await this.#request<{ messages: AgentMessage[] }>({ type: 'get_messages' })
    this.#push({ type: 'bangent_messages', messages })
  }

  #closeDialog(id: string): void {
    clearTimeout(this.#dialogTimers.get(id))
    this.#dialogTimers.delete(id)
    this.#push({ type: 'bangent_ui_closed', id })
  }

  #receive(raw: PiRecord): void {
    const record = raw as SessionRecord
    this.#push(record)
    if (record.type === 'extension_ui_request' && isDialog(record) && record.timeout !== undefined && record.timeout > 0) {
      // Pi answers a dialog itself when its time is up; bangent only closes it for the clients.
      this.#dialogTimers.set(
        record.id,
        setTimeout(() => {
          if (this.#view.dialogs.some((dialog) => dialog.id === record.id)) this.#closeDialog(record.id)
        }, record.timeout),
      )
    }
    if (record.type === 'compaction_end') void this.#refreshMessages().catch(() => {})
  }

  #push(record: SessionRecord): void {
    const entry = { seq: ++this.#seq, record }
    this.#view = applyRecord(this.#view, record)
    this.#buffer.push(entry)
    if (this.#buffer.length > bufferLimit) this.#buffer = this.#buffer.slice(-bufferLimit)
    this.#lastActive = Date.now()
    for (const listener of [...this.#listeners]) listener(entry)
  }
}
