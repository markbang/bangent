import { answerEditText, applyRecord, createSessionView, formatCursor, parseViewProgram, receiptSpan } from '@bangent/protocol';
import type { AgentMessage, AnswerAction, AnswerBase, AnswerEdit, CurrentAnswer } from '@bangent/protocol'
import { branchAnswer, fingerprint, isProposal, maxPromptLength, savedWrite, scoped } from './current-answer'
import type { AnswerWrite } from './current-answer'
import type { ImageContent, ModelRef, ModelsAnswer, PiCommandInfo, PiStateInfo, SessionRecord, SessionResult, SessionStats, SessionView, UiAnswer } from '@bangent/protocol';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/compat'
import { createLocalBashOperations, initTheme } from '@earendil-works/pi-coding-agent';
import type { AgentSession, AgentSessionEvent, AgentSessionRuntime, BashOperations } from '@earendil-works/pi-coding-agent';
import { hasReceipt, matchesDelivery } from '../follow-ups/receipts'
import { catalogModel } from './catalog'
import { usageOf } from '../usage/entries'
import type { UsageRecord } from '../usage/entries'
import { openPiRuntime } from './runtime';
import type { HostExtension } from './runtime';
import { interruptedRun, interruptedText, resumeNote } from './resume';
import type { PendingCall } from './resume';
import { bashJobId, sandboxBashOperations, sandboxBashTool } from './sandbox-tools';
import type { CommandEnvironment, Sandbox } from './sandbox-tools';
import { SandboxOperationError } from '@bangent/sandbox'
import type { FirstMemory } from './first-memory'
import { PiUi } from './ui'
import { InteractiveReply, originalEntry } from './interactive-reply'
import { ReplyStream } from '../sessions/readable-reply'
import type { ReplyProjection } from '../sessions/readable-reply'

export type BufferedRecord = { seq: number; record: SessionRecord } & ReplyProjection

export type Listener = (entry: BufferedRecord) => void

export interface LiveSessionStart {
  cwd: string
  /** Pi's agent directory: the platform's configuration. */
  agentDir: string
  /** The Pi session to resume; a new one when absent. */
  sessionFile?: string
  extensions?: ReadonlyArray<HostExtension>
  /** The model every session runs on, as `--model` in the CLI. */
  model?: ModelRef
  /** Removes secrets from text bangent composes from Pi's diagnostics. */
  redact?: (text: string) => string
  /** Where Pi's tools and `!` commands act; absent, in this process (ADR 0019). */
  sandbox?: Sandbox
  commandEnv?: CommandEnvironment
  /** Pi started (`true`) or settled (`false`) a run. */
  onRun?: (running: boolean, result?: SessionResult) => void
  /** Pi finished spending tokens for now: a run settled or a compaction ended. */
  onSpent?: () => void
}

const bufferLimit = 5000

type Disposition = 'started' | 'queued' | 'handled'

/** The session-file entry that records one submission Pi took: `{ requestId, disposition }` (ADR 0031). */
const receiptEntry = 'bangent_prompt'

const isDisposition = (value: unknown): value is Disposition => value === 'started' || value === 'queued' || value === 'handled'

const described = (description: string | undefined) => (description !== undefined ? { description } : {})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** What crosses to a page: the event as `pi --mode rpc` writes it, without the partial message a delta carries, taken now. */
function toRecord(event: AgentSessionEvent): SessionRecord {
  if (event.type === 'message_update' && event.message.role === 'assistant') {
    const delta = event.assistantMessageEvent
    if ('partial' in delta) {
      const { partial, ...rest } = delta
      const call = rest.type === 'toolcall_start' ? partial.content[rest.contentIndex] : undefined
      return parseWireRecord(JSON.stringify({ type: 'message_update', usage: event.message.usage, assistantMessageEvent: call?.type === 'toolCall' ? { ...rest, id: call.id, toolName: call.name } : rest }))
    }
    return parseWireRecord(JSON.stringify({ type: 'message_update', usage: event.message.usage, assistantMessageEvent: delta }))
  }
  return parseWireRecord(JSON.stringify(event))
}

/** Pi's RPC representation is JSON, including its omission of undefined fields. */
function parseWireRecord(serialized: string): SessionRecord {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Trusted SDK records serialized by this adapter.
  return JSON.parse(serialized) as SessionRecord
}

const stateOf = (session: AgentSession): PiStateInfo => ({
  ...(session.model && { model: { provider: session.model.provider, id: session.model.id } }),
  thinkingLevel: session.thinkingLevel,
  thinkingLevels: session.getAvailableThinkingLevels(),
  ...(session.sessionName !== undefined && { sessionName: session.sessionName }),
  autoCompactionEnabled: session.autoCompactionEnabled,
})

type ToolResultMessage = Extract<AgentSession['messages'][number], { role: 'toolResult' }>

function isJsonDetail(value: unknown): value is NonNullable<ToolResultMessage['details']> | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {return true}
  return typeof value === 'object' && Object.values(value).every(isJsonDetail)
}

const resumingError = () => new LiveSessionError('busy', 'Pi is picking up the run a restart interrupted; wait for it or stop it first.')

export class LiveSessionError extends Error {
  constructor(
    readonly code: 'busy' | 'dialog-not-found' | 'refused',
    text: string,
  ) {
    super(text)
  }
}

function requireReadableDraft(answer: CurrentAnswer, richViews: boolean) {
  if (!richViews && !parseViewProgram(answer.program)) {
    throw new LiveSessionError('refused', 'Open the draft in a compatible editor before submitting changes.')
  }
  return answer
}

let themed = false

/**
 * One Pi session in the server, through Pi's SDK, and what its events add up to. Every record gets a sequence number; the view
 * folded from them and the last `bufferLimit` records let a client start at any point and follow on without a gap. A run
 * belongs to Pi, not to a request: it goes on whether or not anyone is watching.
 */
export class LiveSession {
  readonly epoch = crypto.randomUUID().replaceAll('-', '')
  readonly cwd: string
  readonly ended: Promise<void>
  sessionFile = ''
  sessionId = ''
  #view: SessionView = createSessionView({ host: { status: 'starting' } })
  #seq = 0
  #transcriptRevision = 0
  #buffer: Array<BufferedRecord> = []
  readonly #views = new InteractiveReply()
  readonly #replies = new ReplyStream()
  readonly #listeners = new Set<Listener>()
  readonly #ui = new PiUi((record) => this.#push(record))
  readonly #redact: (text: string) => string
  readonly #sandbox: Sandbox | undefined
  readonly #commandEnv: CommandEnvironment | undefined
  readonly #onRun: LiveSessionStart['onRun']
  #delivery: string | undefined
  #outcome: SessionResult['outcome'] | undefined
  readonly #onSpent: (() => void) | undefined
  /** Set while a run the previous server stopped is being picked up, before Pi runs again. */
  #resuming: AbortController | undefined
  #runtime!: AgentSessionRuntime
  #unsubscribe: (() => void) | undefined
  #end!: () => void
  #bash = false
  /**
   * The answer each request id got, so a delivery that arrives twice is taken once. Read back from the session file when the
   * session opens, so a repeat is still answered after an idle close or a restart.
   */
  readonly #answers = new Map<string, Promise<Disposition>>()
  #editing: { write: AnswerWrite; done: ReturnType<typeof Promise.withResolvers<void>> } | undefined
  #preparing = 0
  #branching = false
  #closing = false
  #shutdownRequested = false
  #lastActive = Date.now()
  #turnStartedAt: number | undefined

  private constructor({ cwd, redact = (text) => text, sandbox, commandEnv, onRun, onSpent }: LiveSessionStart) {
    this.cwd = cwd
    this.#redact = redact
    this.#sandbox = sandbox
    this.#commandEnv = commandEnv
    this.#onRun = onRun
    this.#onSpent = onSpent
    this.ended = new Promise((resolve) => {
      this.#end = resolve
    })
  }

  /** Opens the session in `cwd`, binds its extensions to the page, and reads what it holds. */
  static async start(start: LiveSessionStart): Promise<LiveSession> {
    if (!themed) {
      initTheme()
      themed = true
    }
    const live = new LiveSession(start)
    try {
      const extensions = [...start.extensions ?? [], { name: 'interactive-reply', factory: live.#views.factory }]
      live.#runtime = await openPiRuntime({ ...start, extensions })
    } catch (error) {
      throw new Error(live.#redact(`Pi did not start in ${start.cwd}: ${message(error)}`), { cause: error })
    }
    live.#runtime.setRebindSession(async () => {
      await live.#bind()
      live.#recallReceipts()
      live.#pushState()
      live.#refreshMessages()
    })
    await live.#bind()
    live.#recallReceipts()
    live.#pushState()
    live.#refreshMessages()
    live.#push({ type: 'bangent_host', status: 'running' })
    return live
  }

  /** A list observer does not watch the transcript or keep an idle host alive. */
  onActivityChange?: () => void

  get active(): boolean {
    return this.#view.running || this.#view.bash !== null
  }

  get view(): SessionView {
    return this.#view
  }

  get cursor(): string {
    return formatCursor({ epoch: this.epoch, seq: this.#seq })
  }

  get transcriptEpoch(): string {
    return `${this.epoch}-${this.#transcriptRevision}`
  }

  get exited(): boolean {
    return this.#view.host.status === 'exited'
  }

  /** Pi is working or waiting on the user: answering, running a `!` command, compacting, or showing a dialog. */
  get busy(): boolean {
    return !!this.#editing || this.#view.running || this.#bash || this.#view.compacting !== null || this.#view.dialogs.length > 0
  }

  /** Milliseconds since anything happened or anyone watched, while nothing does. 0 while busy or watched. */
  idleFor(now = Date.now()): number {
    return this.busy || this.#listeners.size > 0 ? 0 : now - this.#lastActive
  }

  /** The records after `seq`, or `reset` when they are no longer all here. */
  since(seq: number): Array<BufferedRecord> | 'reset' {
    if (seq > this.#seq) {return 'reset'}
    const first = this.#buffer[0]?.seq ?? this.#seq + 1
    if (seq < first - 1) {return 'reset'}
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

  get #session(): AgentSession {
    return this.#runtime.session
  }

  /** A name collision or a missing extension must not hide a real prompt. */
  get hasProjectBriefCommand(): boolean {
    return this.#session.extensionRunner.getCommand('brief')?.sourceInfo.path === '<inline:project-brief>'
  }

  originalReply(id: string) {
    if (!this.#view.messages.some(message => message.role === 'assistant' && message.originalReplyId === id)) {return}
    for (const entry of this.#session.sessionManager.getBranch()) {
      if (entry.type !== 'custom' || entry.customType !== originalEntry) {continue}
      const { data } = entry
      if (data && typeof data === 'object' && 'id' in data && data.id === id && 'text' in data && typeof data.text === 'string') {return data.text}
    }
  }

  hasFollowUp(id: string): boolean {
    return hasReceipt(this.#session.sessionManager.getEntries(), id)
  }

  /** Only the latest result on the open branch can become unread, even after a newer reply was acknowledged. */
  isLatestFollowUp(id: string): boolean {
    const messages = this.#session.messages
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (message.role === 'user' || message.role === 'assistant') {return false}
      if (message.role === 'custom' && message.customType === 'bangent-follow-up') {return message.display && matchesDelivery(message.details, id)}
    }
    return false
  }

  /** Readers may already have the note without its receipt. Refresh their snapshot without replaying the message. */
  resetReaders(): void {
    this.#push({ type: 'bangent_reset' })
  }

  /** Pi appends synchronously only while idle. */
  async deliverFollowUp(id: string, content: string, digest?: Array<string>): Promise<boolean> {
    if (this.#closing || this.#resuming || this.#delivery || this.busy || !this.#session.isIdle) {return false}
    const entries = this.#session.sessionManager.getEntries()
    if (!entries.some(entry => entry.type === 'message' && entry.message.role === 'user')) {return false}
    if (this.hasFollowUp(id)) {return true}
    this.#delivery = id
    try {
      const details = digest ? { delivery: id, digest } : id
      await this.#session.sendCustomMessage({ customType: 'bangent-follow-up', content, display: true, details }, { triggerTurn: false })
      return true
    } finally {
      this.#delivery = undefined
    }
  }

  /** Token, cost and context totals Pi reports for this session. */
  stats(): SessionStats {
    const stats = this.#session.getSessionStats()
    return { tokens: stats.tokens, cost: stats.cost, ...(stats.contextUsage && { contextUsage: stats.contextUsage }) }
  }

  /** Every model call this session's file records, for the usage table. */
  usage(): Array<UsageRecord> {
    return usageOf(this.#session.sessionManager.getEntries())
  }

  /**
   * `behavior` defaults to `steer` while Pi is answering, as Enter does in the CLI. Resolves once Pi has taken the prompt.
   * A request id that was already answered is answered the same way again without prompting Pi: the network may deliver a
   * submission twice, whether a browser resent the request or the page retried one whose answer was lost. The session file
   * records each one taken, so this holds across an idle close and a restart.
   */
  prompt(text: string, images: Array<ImageContent> = [], behavior?: 'steer' | 'followUp', requestId?: string, first?: FirstMemory): Promise<Disposition> {
    if (this.#editing) {return Promise.reject(new LiveSessionError('busy', 'Wait until the draft change has been saved.'))}
    const answered = requestId === undefined ? undefined : this.#answers.get(requestId)
    if (answered) {return answered}
    if (this.#resuming) {return Promise.reject(resumingError())}
    const streamingBehavior = behavior ?? (this.#view.running ? 'steer' : undefined)
    this.#preparing++
    const answer = new Promise<Disposition>((resolve, reject) => {
      let taken = false
      const accept = (disposition: Disposition) => {
        taken = true
        if (first && disposition === 'started' && !this.#session.sessionManager.getEntries().some(entry => entry.type === 'message' && entry.message.role === 'user')) {
          first.start(requestId)
        }
        if (requestId) {this.#taken(requestId, disposition)}
        resolve(disposition)
      }
      this.#session
        .prompt(text, {
          ...(images.length > 0 && { images }),
          ...(streamingBehavior && { streamingBehavior }),
          source: 'rpc',
          preflightResult: accept,
        })
        .then(() => {
          if (!taken) {accept('handled')}
        })
        .catch((error: unknown) => {
          if (!taken) {reject(new LiveSessionError('refused', message(error)))}
        })
        .finally(() => first?.finish())
    }).finally(() => {this.#preparing--})
    if (requestId === undefined) {return answer}
    // A refused prompt is forgotten, so retrying it after the cause is fixed can work; a taken one stays answered.
    const remembered = answer.catch((error: unknown) => {
      if (this.#answers.get(requestId) === remembered) {this.#answers.delete(requestId)}
      throw error
    })
    this.#answers.set(requestId, remembered)
    return remembered
  }

  #baseline(base: AnswerBase, richViews: boolean) {
    if (this.busy || this.#preparing || this.#branching || this.#delivery || this.#closing || this.#resuming || !this.#session.isIdle) {
      throw new LiveSessionError('busy', 'Wait until Pi is idle, then check the current draft.')
    }
    const current = branchAnswer(this.#session.sessionManager.getBranch())
    if (!current || current.id !== base.id || scoped(this.sessionId, current).revision !== base.revision) {
      throw new LiveSessionError('refused', 'The draft changed. Review it before trying again.')
    }
    return requireReadableDraft(current, richViews)
  }

  #repeated(requestId: string, digest: string) {
    const manager = this.#session.sessionManager
    const existing = manager.getEntries().find(entry => savedWrite(entry)?.requestId === requestId)
    if (existing && savedWrite(existing)?.fingerprint === digest && manager.getBranch().includes(existing)) {return true}
    if (existing || this.#answers.has(requestId)) {throw new LiveSessionError('refused', 'That request already belongs to another submission.')}
    return false
  }

  async editAnswer(edit: AnswerEdit, requestId: string, text: string, notes: Array<string>, images: Array<ImageContent>, attachments: Array<string>, richViews = false): Promise<boolean> {
    const changes = edit.changes.map(({ name, value }) => [name, Array.isArray(value) ? value.map(item => [item.text, item.checked]) : value])
    const digest = fingerprint(this.sessionId, edit.id, edit.revision, changes, text, attachments)
    if (this.#editing?.write.requestId === requestId && this.#editing.write.fingerprint === digest) {
      await this.#editing.done.promise
      return false
    }
    if (this.#repeated(requestId, digest)) {return false}
    const current = this.#baseline(edit, richViews)
    const lines = answerEditText(current, edit.changes)
    if (!lines) {throw new LiveSessionError('refused', 'Check the changed fields and values before sending.')}
    const prompt = [text, lines, ...notes].filter(Boolean).join('\n\n')
    if (prompt.length > maxPromptLength && edit.changes.some(item => Array.isArray(item.value))) {
      throw new LiveSessionError('refused', 'Shorten the message or collection before sending.')
    }
    const write: AnswerWrite = { ...edit, revision: current.revision, requestId, fingerprint: digest, action: 'edit', next: crypto.randomUUID() }
    const done = Promise.withResolvers<void>()
    this.#editing = { write, done }
    const firstLine = text ? text.split('\n').length + 2 : 1
    this.#views.pendingEdit = { text: prompt, write, firstLine, lastLine: firstLine + lines.split('\n').length - 1 }
    // Pi emits message_end just before its synchronous append. Only that append may release this submission.
    void this.#session.prompt(prompt, { source: 'rpc', images, expandPromptTemplates: false }).then(
      () => done.reject(new LiveSessionError('refused', 'Pi did not save this draft change. Check the current draft and try again.')),
      (error: unknown) => done.reject(new LiveSessionError('refused', message(error))),
    )
    try {
      await done.promise
      return true
    } finally {
      this.#views.pendingEdit = undefined
      this.#editing = undefined
    }
  }

  changeAnswer(action: AnswerAction, chinese: boolean, richViews = false): CurrentAnswer {
    const accept = action.action === 'accept'
    const token = accept ? action.proposalId : action.undoId
    const digest = fingerprint(this.sessionId, action.id, action.revision, action.action, token)
    if (this.#repeated(action.requestId, digest)) {
      if (!this.#view.currentAnswer) {throw new LiveSessionError('refused', 'Reopen the current draft.')}
      return requireReadableDraft(this.#view.currentAnswer, richViews)
    }
    const current = this.#baseline(action, richViews)
    const change = accept ? current.proposal?.change : current.undo?.change
    if (!change || token !== (accept ? current.proposal?.proposalId : current.undo?.undoId)) {
      throw new LiveSessionError('refused', 'This change is no longer available. Review the current draft.')
    }
    const lines = answerEditText(current, [change])
    if (!lines) {throw new LiveSessionError('refused', 'Review the current draft before applying this change.')}
    const bangentChange: AnswerWrite = {
      action: action.action, id: current.id, revision: current.revision, next: crypto.randomUUID(), changes: [change], requestId: action.requestId, fingerprint: digest,
    }
    const prefix = chinese ? (accept ? '已应用：' : '已撤销，恢复为：') : (accept ? 'Applied: ' : 'Undone. Restored: ')
    const content = prefix + lines
    const user = { role: 'user' as const, content, timestamp: Date.now(), bangentChange }
    this.#session.sessionManager.appendMessage(user)
    this.#session.refreshContext()
    this.#push({ type: 'message_end', message: user })
    const saved = this.#refreshAnswer()
    if (!saved) {throw new LiveSessionError('refused', 'Reopen the current draft.')}
    return saved
  }

  /**
   * Starts a `!` command; its output streams as records and lands in the conversation when it ends. A request id that was
   * already taken is not run again, as with a prompt.
   */
  bash(command: string, excludeFromContext = false, requestId?: string): void {
    if (requestId !== undefined && this.#answers.has(requestId)) {return}
    if (this.#resuming) {throw resumingError()}
    if (this.#editing || this.#bash) {throw new LiveSessionError('busy', 'Pi is busy in this session; wait for it or stop it first.')}
    this.#bash = true
    if (requestId !== undefined) {
      this.#answers.set(requestId, Promise.resolve('started'))
      this.#taken(requestId, 'started')
    }
    const id = crypto.randomUUID()
    this.#push({ type: 'bangent_bash', id, command, done: false })
    const session = this.#session
    void (async () => {
      const handled = await session.extensionRunner.emitUserBash({ type: 'user_bash', command, excludeFromContext, cwd: session.sessionManager.getCwd() })
      if (handled?.result) {session.recordBashResult(command, handled.result, { excludeFromContext })}
      else {
        let operations: BashOperations | undefined = handled?.operations ?? (this.#sandbox && sandboxBashOperations(this.#sandbox))
        if (!operations && this.#commandEnv) {
          const env = this.#commandEnv()
          const local = createLocalBashOperations({ shellPath: session.settingsManager.getShellPath() })
          operations = { exec: (command, cwd, options) => local.exec(command, cwd, { ...options, env: { ...process.env, ...options.env, ...env } }) }
        }
        await session.executeBash(command, undefined, { excludeFromContext, id, ...(operations && { operations }) })
      }
    })()
      .then(() => this.#refreshMessages())
      .catch((error: unknown) => this.#push({ type: 'bangent_error', message: `! ${command}: ${message(error)}` }))
      .finally(() => {
        this.#bash = false
        this.#push({ type: 'bangent_bash', id, command, done: true })
      })
  }

  /** Stops the running answer, retry or `!` command, and waits until Pi is idle. */
  async abort(): Promise<void> {
    if (this.#resuming) {
      this.#resuming.abort()
      return
    }
    const session = this.#session
    if (this.#bash) {session.abortBash()}
    if (this.#view.retry) {session.abortRetry()}
    await session.abort()
  }

  async setModel(ref: ModelRef, thinking?: string): Promise<PiStateInfo> {
    const model = this.#session.modelRuntime.getAvailableSnapshot().find((m) => m.provider === ref.provider && m.id === ref.id)
    if (!model) {throw new LiveSessionError('refused', `Model not found: ${ref.provider}/${ref.id}`)}
    const levels = getSupportedThinkingLevels(model)
    const level = levels.find(candidate => candidate === thinking)
    if (thinking !== undefined && level === undefined) {throw new LiveSessionError('refused', `Choose a thinking level this model supports: ${levels.join(', ')}.`)}
    await this.#session.setModel(model)
    if (level !== undefined) {this.#session.setThinkingLevel(level)}
    return this.#pushState()
  }

  async setThinkingLevel(level: string): Promise<PiStateInfo> {
    const levels = this.#session.getAvailableThinkingLevels()
    const supported = levels.find((candidate) => candidate === level)
    if (supported === undefined) {throw new LiveSessionError('refused', `Choose a thinking level this model supports: ${levels.join(', ')}.`)}
    this.#session.setThinkingLevel(supported)
    return this.#pushState()
  }

  async models(): Promise<ModelsAnswer> {
    const session = this.#session
    return {
      models: session.modelRuntime.getAvailableSnapshot().map((model) => catalogModel(model, session.settingsManager)),
      thinkingLevels: session.getAvailableThinkingLevels(),
    }
  }

  /** Extension commands, prompt templates and skills, as `get_commands` lists them. */
  async commands(): Promise<Array<PiCommandInfo>> {
    const session = this.#session
    return [
      ...session.extensionRunner.getRegisteredCommands().map((command) => ({ name: command.invocationName, source: 'extension' as const, ...described(command.description) })),
      ...session.promptTemplates.map((template) => ({ name: template.name, source: 'prompt' as const, ...described(template.description) })),
      ...session.resourceLoader.getSkills().skills.map((skill) => ({ name: `skill:${skill.name}`, source: 'skill' as const, ...described(skill.description) })),
    ]
  }

  /** Compacts in the background; its records say when it is done, and the conversation is read again then. */
  compact(instructions?: string): void {
    void this.#session.compact(instructions).catch((error: unknown) => this.#push({ type: 'bangent_error', message: `Compaction failed: ${message(error)}` }))
  }

  async forkPoints(): Promise<Array<{ entryId: string; text: string }>> {
    return this.#session.getUserMessagesForForking().map(({ entryId, text }) => ({ entryId, text }))
  }

  /**
   * Pi's fork and clone move this session to a new session file, as `/fork` and `/clone` do in the CLI; the old file stays as
   * it was. Resolves with the new file, and the forked prompt's text for `fork`; undefined if an extension cancelled it.
   */
  async branch(how: { fork: string } | 'clone'): Promise<{ sessionFile: string; text?: string } | undefined> {
    if (this.busy) {throw new LiveSessionError('busy', 'Pi is busy in this session; wait for it or stop it first.')}
    let entryId: string
    if (how === 'clone') {
      const leaf = this.#session.sessionManager.getLeafId()
      if (!leaf) {throw new LiveSessionError('refused', 'Cannot clone session: no current entry selected')}
      entryId = leaf
    } else {entryId = how.fork}
    this.#branching = true
    const result = await this.#runtime.fork(entryId, how === 'clone' ? { position: 'at' } : undefined).catch((error: unknown) => {
      throw new LiveSessionError('refused', message(error))
    }).finally(() => {this.#branching = false})
    if (result.cancelled) {return undefined}
    return { sessionFile: this.sessionFile, ...(result.selectedText !== undefined && { text: result.selectedText }) }
  }

  /**
   * Picks up the run the previous server stopped in the middle of (ADR 0020). Each unanswered tool call gets its result: a bash
   * command still running, or finished, in the sandbox is read to its end; any other call is marked interrupted. Then Pi
   * continues with a note that says why. Resolves once Pi runs again, or false when the run had already ended.
   */
  async resume(): Promise<boolean> {
    const session = this.#session
    const { resumable, pending } = interruptedRun(session.messages)
    if (!resumable || this.busy) {return false}
    const resuming = new AbortController()
    this.#resuming = resuming
    this.#push({ type: 'agent_start' })
    try {
      for (const call of pending) {this.#push({ type: 'tool_execution_start', toolCallId: call.id, toolName: call.name, args: call.arguments })}
      const results = await Promise.all(pending.map((call) => this.#recover(call, resuming.signal)))
      for (const result of results) {
        session.sessionManager.appendMessage(result)
        this.#push({ type: 'tool_execution_end', toolCallId: result.toolCallId, toolName: result.toolName, result: { content: result.content, ...(result.details !== undefined && { details: result.details }) }, isError: result.isError })
      }
      if (results.length > 0) {
        session.refreshContext()
        this.#refreshMessages()
      }
    } catch (error) {
      this.#push({ type: 'bangent_error', message: `Picking up the interrupted run failed: ${message(error)}` })
      this.#push({ type: 'agent_settled', aborted: true })
      return false
    } finally {
      this.#resuming = undefined
    }
    if (resuming.signal.aborted) {
      this.#push({ type: 'agent_settled', aborted: true })
      return false
    }
    void session
      .sendCustomMessage({ customType: 'bangent-resume', content: resumeNote, display: true }, { triggerTurn: true })
      .catch((error: unknown) => this.#push({ type: 'bangent_error', message: this.#redact(`Pi did not continue the interrupted run: ${message(error)}`) }))
      .finally(() => {
        if (this.#view.running) {this.#push({ type: 'agent_settled', aborted: false })}
      })
    return true
  }

  /** The result of a tool call the restart cut off. */
  async #recover(call: PendingCall, signal: AbortSignal): Promise<ToolResultMessage> {
    const result = (content: ToolResultMessage['content'], isError: boolean, details?: ToolResultMessage['details']): ToolResultMessage => ({
      role: 'toolResult',
      toolCallId: call.id,
      toolName: call.name,
      content,
      ...(details !== undefined && { details }),
      isError,
      timestamp: Date.now(),
    })
    if (call.name !== 'bash' || !this.#sandbox) {return result([{ type: 'text', text: interruptedText(call.name) }], true)}
    const tool = sandboxBashTool(this.#sandbox, this.cwd, bashJobId(this.#session.sessionId, call.id), { attach: true })
    try {
      const done = await tool.execute(call.id, call.arguments, signal, (partial) => this.#push({ type: 'tool_execution_update', toolCallId: call.id, toolName: call.name, args: call.arguments, partialResult: partial }), this.#session.extensionRunner.createToolContext(call.id, signal))
      const details: unknown = done.details
      if (details !== undefined && !isJsonDetail(details)) {throw new Error('Recovered bash result has non-JSON details')}
      return result(done.content, false, details)
    } catch (error) {
      const text = error instanceof SandboxOperationError && error.code === 'ENOJOB' ? `${interruptedText(call.name)} ${error.message}` : message(error)
      return result([{ type: 'text', text }], true)
    }
  }

  /** Answers an open dialog. False if no such dialog is open: it was answered already or ran out of time. */
  answer(id: string, answer: UiAnswer): boolean {
    return this.#ui.answer(id, answer)
  }

  /** Tells every follower the session moved, as after a fork. */
  moved(sessionId: string): void {
    this.#push({ type: 'bangent_moved', sessionId })
  }

  /** Disposes of the session, as quitting the CLI does: a running answer or command is stopped. */
  async close(): Promise<void> {
    if (this.#closing) {return this.ended}
    this.#closing = true
    this.#ui.cancelAll()
    try {
      await this.#runtime.dispose()
    } finally {
      this.#unsubscribe?.()
      this.#push({ type: 'bangent_host', status: 'exited' })
      this.#end()
    }
  }

  /** Subscribes to the current session and binds its extensions to the page, as RPC mode does after every replacement. */
  async #bind(): Promise<void> {
    const session = this.#session
    this.sessionFile = session.sessionFile ?? this.sessionFile
    this.sessionId = session.sessionId
    this.#unsubscribe?.()
    this.#unsubscribe = session.subscribe(event => {
      // pi.appendEntry also broadcasts the private entry. Never put it in the replay ring.
      if (event.type === 'entry_appended' && event.entry.type === 'custom' && event.entry.customType === originalEntry) {return}
      if (this.#views.delivery.privateUpdate(event)) {return}
      const update = event.type === 'message_update' && event.assistantMessageEvent
      const finalText = update && update.type === 'text_end' && update.partial.stopReason === 'stop' && update.contentIndex === update.partial.content.length - 1
      this.#receive(this.#views.project(toRecord(event), finalText))
    })
    await session.bindExtensions({
      uiContext: this.#ui.context,
      mode: 'rpc',
      commandContextActions: {
        waitForIdle: () => session.waitForIdle(),
        newSession: (options) => this.#runtime.newSession(options),
        fork: async (entryId, options) => ({ cancelled: (await this.#runtime.fork(entryId, options)).cancelled }),
        navigateTree: async (targetId, options) => {
          const leaf = session.sessionManager.getLeafId()
          try {
            return { cancelled: (await session.navigateTree(targetId, options)).cancelled }
          } finally {
            if (session === this.#session && session.sessionManager.getLeafId() !== leaf) {this.#refreshMessages()}
          }
        },
        switchSession: (path, options) => this.#runtime.switchSession(path, options),
        reload: () => session.reload(),
      },
      shutdownHandler: () => {
        this.#shutdownRequested = true
        setImmediate(() => this.#shutdownIfIdle())
      },
      onError: (error) => this.#push({ type: 'extension_error', extensionPath: error.extensionPath, event: error.event, error: error.error }),
    })
    for (const diagnostic of this.#runtime.takeUnreportedDiagnostics()) {
      if (diagnostic.type === 'error') {this.#push({ type: 'bangent_error', message: this.#redact(diagnostic.message) })}
    }
  }

  /** An extension asked to quit (`ctx.shutdown()`): the session closes once Pi is idle, as the CLI exits. */
  #shutdownIfIdle(): void {
    if (this.#shutdownRequested && !this.#closing && this.#session.isIdle && !this.#bash) {void this.close()}
  }

  #pushState(): PiStateInfo {
    this.#push({ type: 'bangent_state', state: stateOf(this.#session) })
    return this.#view.state
  }

  /** Records a submission Pi took, in the session file first, so its receipt outlives this process. */
  #taken(requestId: string, disposition: Disposition): void {
    this.#session.sessionManager.appendCustomEntry(receiptEntry, { requestId, disposition })
    this.#push({ type: 'bangent_prompt_taken', requestId, ...(disposition === 'started' && { started: true }) })
  }

  /** Every submission the session file records as taken, oldest first. */
  #receipts(): Array<{ requestId: string; disposition: Disposition }> {
    const branch = new Set(this.#session.sessionManager.getBranch())
    return this.#session.sessionManager.getEntries().flatMap<{ requestId: string; disposition: Disposition }>((entry) => {
      const saved = savedWrite(entry)
      if (saved?.action === 'edit' && branch.has(entry)) {return [{ requestId: saved.requestId, disposition: 'started' }]}
      if (entry.type !== 'custom' || entry.customType !== receiptEntry) {return []}
      const data: unknown = entry.data
      if (!data || typeof data !== 'object' || !('requestId' in data) || typeof data.requestId !== 'string' || !('disposition' in data) || !isDisposition(data.disposition)) {return []}
      return [{ requestId: data.requestId, disposition: data.disposition }]
    })
  }

  #recallReceipts(): void {
    for (const { requestId, disposition } of this.#receipts()) {
      if (!this.#answers.has(requestId)) {this.#answers.set(requestId, Promise.resolve(disposition))}
    }
  }

  #refreshMessages(): void {
    const turns = this.#session.sessionManager.getBranch().flatMap((entry) => {
      if (entry.type !== 'custom' || entry.customType !== 'bangent_turn') {return []}
      const data = entry.data
      if (!data || typeof data !== 'object' || !('timestamp' in data) || typeof data.timestamp !== 'number' || !('durationMs' in data) || typeof data.durationMs !== 'number') {return []}
      return [{ timestamp: data.timestamp, durationMs: data.durationMs }]
    })
    const receipts = this.#receipts().slice(-receiptSpan).map((receipt) => receipt.requestId)
    this.#push(parseWireRecord(JSON.stringify({ type: 'bangent_messages', messages: this.#session.messages, turns, receipts })))
    this.#refreshAnswer()
  }

  #refreshAnswer() {
    const entries = this.#session.sessionManager.getBranch()
    const answer = branchAnswer(entries)
    const currentAnswer = answer && scoped(this.sessionId, answer)
    if (JSON.stringify(currentAnswer) !== JSON.stringify(this.#view.currentAnswer)) {
      this.#push({ type: 'bangent_answer', currentAnswer: currentAnswer ?? null })
    }
    const pending = this.#editing
    if (pending && answer?.revision === pending.write.next && entries.some(entry => savedWrite(entry)?.fingerprint === pending.write.fingerprint)) {
      const { requestId } = pending.write
      if (!this.#answers.has(requestId)) {
        this.#answers.set(requestId, Promise.resolve('started'))
        this.#push({ type: 'bangent_prompt_taken', requestId, started: true })
      }
      pending.done.resolve()
    }
    return currentAnswer
  }

  #receive(record: SessionRecord): void {
    if (record.type === 'turn_start') {this.#turnStartedAt = Date.now()}
    this.#push(record)
    if (record.type === 'message_end' && (record.message.role === 'user' || record.message.role === 'assistant')) {
      queueMicrotask(() => {this.#refreshAnswer()})
    }
    if (record.type === 'turn_end' && this.#turnStartedAt !== undefined) {
      const turn = { timestamp: record.message.timestamp, durationMs: Date.now() - this.#turnStartedAt }
      this.#session.sessionManager.appendCustomEntry('bangent_turn', turn)
      this.#push({ type: 'bangent_turn', ...turn })
      this.#turnStartedAt = undefined
    }
    if (record.type === 'compaction_end') {this.#refreshMessages()}
    if (record.type === 'agent_settled') {this.#shutdownIfIdle()}
  }

  #wire(message: AgentMessage): AgentMessage {
    if (message.role === 'user' && 'bangentChange' in message) {
      return { role: 'user', content: message.content, timestamp: message.timestamp }
    }
    if (message.role === 'assistant' && 'bangentProposal' in message) {
      const { bangentProposal, ...plain } = message
      return isProposal(bangentProposal) ? { ...plain, bangentProposal: scoped(this.sessionId, bangentProposal) } : plain
    }
    return message
  }

  #push(record: SessionRecord): void {
    if (record.type === 'bangent_messages' || record.type === 'agent_end') {
      record = { ...record, messages: record.messages.map(item => this.#wire(item)) }
    } else if (record.type === 'message_start' || record.type === 'message_end' || record.type === 'turn_end') {
      record = { ...record, message: this.#wire(record.message) }
    }
    if (record.type === 'agent_start' && !this.#view.running) {
      this.#outcome = undefined
      this.#onRun?.(true)
    }
    if (this.#delivery && record.type === 'message_end' && record.message.role === 'custom' && record.message.customType === 'bangent-follow-up') {
      record = { ...record, resultId: this.#delivery }
    }
    if (record.type === 'message_end' && record.message.role === 'assistant') {
      const { stopReason } = record.message
      this.#outcome = stopReason === 'error' ? 'error' : stopReason === 'stop' || stopReason === 'length' ? 'reply' : undefined
    }
    if (record.type === 'agent_settled' && this.#view.running) {
      const result = !record.aborted && this.#outcome ? { id: crypto.randomUUID(), outcome: this.#outcome } : undefined
      this.#onRun?.(false, result)
      if (result) {record = { ...record, resultId: result.id }}
    }
    const entry = { seq: ++this.#seq, record, ...this.#replies.capture(record) }
    if (record.type === 'bangent_messages') {this.#transcriptRevision = entry.seq}
    const wasActive = this.active
    const firstDialog = this.#view.dialogs[0]
    this.#view = applyRecord(this.#view, record)
    if (this.active !== wasActive || this.#view.dialogs[0] !== firstDialog) {this.onActivityChange?.()}
    this.#buffer.push(entry)
    if (this.#buffer.length > bufferLimit) {this.#buffer = this.#buffer.slice(-bufferLimit)}
    this.#lastActive = Date.now()
    const listeners = [...this.#listeners]
    for (const listener of listeners) {listener(entry)}
    if (record.type === 'agent_settled' || record.type === 'compaction_end') {this.#onSpent?.()}
  }
}
