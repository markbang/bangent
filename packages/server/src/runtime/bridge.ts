import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Exit, MemoryInfo, OutputInfo } from '../executor'
import { type ApprovalDecision, type ApprovalHook, defaultApproval } from './approval'
import { BridgeError, type BridgeErrorCode, describe, RuntimeError } from './errors'
import { editFile, type FileTree, readFile, writeFile } from './files'

export const bridgeSocketEnv = 'BANGENT_TOOL_SOCKET'
export const bridgeTokenEnv = 'BANGENT_TOOL_TOKEN'

export interface BridgeOptions {
  /** Decides every bash request before it starts; default `defaultApproval`. */
  approval?: ApprovalHook
  /** Largest file `read` returns and `write`/`edit` produce; default 1 MiB. */
  fileLimitBytes?: number
  /** Wall-clock limit for a bash request that names none; default 30 s. */
  timeoutMs?: number
  /** Per-stream output cap for a bash request that names none; default 1 MiB. */
  outputLimitBytes?: number
  /** Receives every audit entry; without it each entry is a JSON `console.warn` line. */
  onAudit?: (entry: BridgeAuditEntry) => void
  /** Directories outside the workspace that `read` may open by absolute path, read-only: the skill directories Pi lists. */
  readRoots?: readonly string[]
}

/** Never holds a token, argv beyond the program name, file content or output. */
export interface BridgeAuditEntry {
  at: number
  runId: string
  event: 'unauthorized' | 'denied' | 'pending' | 'approved' | 'closed'
  detail: string
  approvalId?: string
}

export interface ToolBridge {
  /** `0600` socket in a `0700` directory under the runtime data directory; exists only while the agent-host run is alive. */
  readonly socketPath: string
  /** Bearer token for this run only; held in memory, never stored or logged. */
  readonly token: string
  readonly audit: readonly BridgeAuditEntry[]
  /** Bash requests waiting for the user, oldest first. They live in memory only and end with the run. */
  pending(): PendingApproval[]
  /**
   * The user's answer to a pending approval, recorded by the host, never over the socket. It runs nothing: the agent's
   * `POST /approvals/<id>` then runs the command only if both it and this answer allow it. One answer per approval; false if
   * there is no such pending approval or it was already answered.
   */
  decide(approvalId: string, decision: 'allow' | 'deny'): boolean
  close(): Promise<void>
}

export interface PendingApproval {
  approvalId: string
  argv: string[]
  cwd: string
  reason?: string
  /** The host's answer, once given. */
  decision: 'allow' | 'deny' | null
  requestedAt: number
}

export type BashLimits = { timeoutMs: number; idleTimeoutMs: number; cpuSeconds?: number; memoryBytes?: number; memorySampleMs?: number }
export type BashSpec = { argv: string[]; cwd: string; limits: BashLimits; outputLimitBytes: number }
type ResourceLimit = 'cpuSeconds' | 'memoryBytes'
const resourceLimits: readonly ResourceLimit[] = ['cpuSeconds', 'memoryBytes']
export type BashOutcome = { runId: string; exit: Exit; stdout: OutputInfo; stderr: OutputInfo; memory: MemoryInfo | null }

export const bridgeDefaults = { fileLimitBytes: 1024 * 1024, timeoutMs: 30_000, outputLimitBytes: 1024 * 1024 }

const statusOf: Record<BridgeErrorCode, number> = {
  unauthorized: 401,
  not_found: 404,
  method_not_allowed: 405,
  invalid_json: 400,
  invalid_request: 400,
  unknown_tool: 400,
  approval_required: 403,
  approval_pending: 202,
  approval_unknown: 404,
  approval_failed: 500,
  limit_unavailable: 422,
  limit_exceeded: 422,
  bridge_closed: 503,
  path_invalid: 400,
  path_absolute: 400,
  path_escape: 400,
  path_symlink_file: 400,
  path_symlink_dir: 400,
  path_protected: 403,
  not_a_directory: 400,
  not_a_file: 400,
  file_not_found: 404,
  file_too_large: 413,
  edit_no_match: 409,
  edit_ambiguous: 409,
  io_failed: 500,
}

/** Errors of the runtime itself (the agent ended, the runtime closed) rather than of the command's spec. */
const runtimeConflicts = new Set(['invalid_start', 'workspace_busy', 'workspace_running', 'runtime_closed'])

/** Longest `sun_path` on Linux, without its terminating NUL. */
export const maxSocketPath = 107
const retainedTokens = 1024
/** A bash request may outlast Bun's default 10 s idle timeout. bun-types 1.4.5 omits `idleTimeout` from unix-socket options; the server honours it. */
const unixNoIdleTimeout: object = { idleTimeout: 0 }

const digest = (token: string) => createHash('sha256').update(token).digest()

/** Hashes of the tokens of ended runs, kept in memory so a reused one is named in the audit log. */
export class RetiredTokens {
  readonly #runs = new Map<string, string>()

  add(token: string, runId: string): void {
    this.#runs.set(digest(token).toString('hex'), runId)
    if (this.#runs.size > retainedTokens) this.#runs.delete(this.#runs.keys().next().value!)
  }

  find(token: string): string | undefined {
    return this.#runs.get(digest(token).toString('hex'))
  }
}

/** Makes `<dataDir>/bridge` a private directory and removes the sockets a crashed runtime left in it. Call it holding the data directory's lock, so no other runtime's run is alive. */
export function prepareBridgeDir(dataDir: string): { dir: string; removed: string[] } {
  const dir = join(dataDir, 'bridge')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stats = lstatSync(dir)
  if (!stats.isDirectory() || stats.uid !== process.getuid!()) {
    throw new RuntimeError('bridge_failed', `${dir} must be a directory owned by this user, not a link or another user's file; remove it and start again`)
  }
  chmodSync(dir, 0o700)
  const removed: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (name.endsWith('.sock') && lstatSync(path).isSocket()) {
      rmSync(path, { force: true })
      removed.push(path)
    }
  }
  return { dir, removed }
}

type BridgeStart = {
  dir: string
  runId: string
  /** Where `read`, `write` and `edit` resolve paths; `options.readRoots` are already part of it. */
  tree: FileTree
  options: BridgeOptions
  retired: RetiredTokens
  bash: (spec: BashSpec) => Promise<BashOutcome>
  /** Runs a `write` or `edit` in its turn among the run's commands, where one may not overlap a command. */
  serial?: <T>(change: () => T) => Promise<T>
}

/** Listens on `<dir>/<runId>.sock`. Requests wait for `activate()` (the run's lease is in place) before they are served. */
export function openBridge(start: BridgeStart): LocalToolBridge {
  const socketPath = join(start.dir, `${start.runId}.sock`)
  if (Buffer.byteLength(socketPath) > maxSocketPath) {
    throw new RuntimeError('bridge_failed', `tool socket path ${socketPath} is longer than ${maxSocketPath} bytes; use a shorter runtime data directory`)
  }
  return new LocalToolBridge(start, socketPath)
}

export class LocalToolBridge implements ToolBridge {
  readonly token = randomBytes(32).toString('base64url')
  readonly audit: BridgeAuditEntry[] = []
  readonly #digest = digest(this.token)
  readonly #server: ReturnType<typeof Bun.serve>
  readonly #fileLimit: number
  #activate!: () => void
  readonly #active = new Promise<void>((resolve) => (this.#activate = resolve))
  #closing: Promise<void> | null = null
  readonly #pending = new Map<string, { approval: PendingApproval; spec: BashSpec }>()

  constructor(
    readonly start: BridgeStart,
    readonly socketPath: string,
  ) {
    this.#fileLimit = start.options.fileLimitBytes ?? bridgeDefaults.fileLimitBytes
    try {
      this.#server = Bun.serve({
        unix: socketPath,
        ...unixNoIdleTimeout,
        maxRequestBodySize: this.#fileLimit * 6 + 64 * 1024,
        fetch: (request) => this.#serve(request),
      })
    } catch (error) {
      throw new RuntimeError('bridge_failed', `could not listen on tool socket ${socketPath}: ${describe(error)}`, { cause: error })
    }
    try {
      chmodSync(socketPath, 0o600)
    } catch (error) {
      void this.#server.stop(true)
      rmSync(socketPath, { force: true })
      throw new RuntimeError('bridge_failed', `could not make tool socket ${socketPath} private: ${describe(error)}`, { cause: error })
    }
  }

  activate(): void {
    this.#activate()
  }

  /** Stops serving, unlinks the socket and retires the token; never rejects, so the run's lease is always released after it. */
  close(reason = 'closed by the runtime'): Promise<void> {
    this.#closing ??= (async () => {
      this.#activate()
      try {
        await this.#server.stop(true)
      } catch {}
      try {
        rmSync(this.socketPath, { force: true })
      } catch {}
      this.start.retired.add(this.token, this.start.runId)
      const dropped = this.#pending.size
      this.#pending.clear()
      this.#record({ event: 'closed', detail: dropped === 0 ? reason : `${reason}; ${dropped} pending approval${dropped === 1 ? '' : 's'} dropped, nothing ran` })
    })()
    return this.#closing
  }

  pending(): PendingApproval[] {
    return [...this.#pending.values()].map(({ approval }) => ({ ...approval, argv: [...approval.argv] }))
  }

  decide(approvalId: string, decision: 'allow' | 'deny'): boolean {
    const entry = this.#pending.get(approvalId)
    if (this.#closing || !entry || entry.approval.decision !== null) return false
    entry.approval.decision = decision
    return true
  }

  #record(entry: Omit<BridgeAuditEntry, 'at' | 'runId'>): void {
    const full: BridgeAuditEntry = { at: Date.now(), runId: this.start.runId, ...entry }
    this.audit.push(full)
    const sink = this.start.options.onAudit
    if (sink) {
      try {
        sink(full)
      } catch {}
    } else {
      console.warn(JSON.stringify({ toolBridgeAudit: full }))
    }
  }

  async #serve(request: Request): Promise<Response> {
    try {
      if (this.#closing) throw new BridgeError('bridge_closed', `agent run ${this.start.runId} has ended; its tool endpoint is closed`)
      this.#authorize(request.headers.get('authorization'))
      const path = new URL(request.url).pathname
      const approvalId = /^\/approvals\/([^/]+)$/.exec(path)?.[1]
      if (path !== '/tools' && approvalId === undefined) throw new BridgeError('not_found', 'the tool endpoint is POST /tools; a pending approval is answered at POST /approvals/<id>')
      if (request.method !== 'POST') throw new BridgeError('method_not_allowed', `the tool endpoint is POST ${path}, not ${request.method}`)
      let body: unknown
      try {
        body = JSON.parse(await request.text())
      } catch (error) {
        throw new BridgeError('invalid_json', `request body is not JSON: ${describe(error)}`)
      }
      await this.#active
      if (this.#closing) throw new BridgeError('bridge_closed', `agent run ${this.start.runId} has ended; its tool endpoint is closed`)
      return Response.json({ ok: true, result: approvalId === undefined ? await this.#dispatch(body) : await this.#resolve(decodeURIComponent(approvalId), body) })
    } catch (error) {
      return failure(error)
    }
  }

  #authorize(header: string | null): void {
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null
    if (token !== null && timingSafeEqual(digest(token), this.#digest)) return
    const ended = token === null ? undefined : this.start.retired.find(token)
    const detail = token === null ? 'no bearer token' : ended ? `token of ended agent run ${ended}` : 'wrong token'
    this.#record({ event: 'unauthorized', detail })
    throw new BridgeError('unauthorized', `${detail}; send Authorization: Bearer <token> with the token of agent run ${this.start.runId}`)
  }

  async #dispatch(body: unknown): Promise<unknown> {
    if (!isObject(body)) throw new BridgeError('invalid_request', 'request body must be an object {tool, args}')
    const { tool, args } = body
    if (typeof tool !== 'string') throw new BridgeError('invalid_request', 'tool must be a string: bash, read, write or edit')
    if (!isObject(args)) throw new BridgeError('invalid_request', `${tool}.args must be an object`)
    const { tree, serial = async (change) => change() } = this.start
    switch (tool) {
      case 'bash':
        return this.#bash(args)
      case 'read':
        onlyKeys(tool, args, ['path'])
        return readFile(tree, args.path, this.#fileLimit)
      case 'write':
        onlyKeys(tool, args, ['path', 'content'])
        return serial(() => writeFile(tree, args.path, args.content, this.#fileLimit))
      case 'edit':
        onlyKeys(tool, args, ['path', 'oldText', 'newText'])
        return serial(() => editFile(tree, args.path, args.oldText, args.newText, this.#fileLimit))
      default:
        throw new BridgeError('unknown_tool', `unknown tool ${JSON.stringify(tool)}; the tools are bash, read, write and edit`)
    }
  }

  async #bash(args: Record<string, unknown>): Promise<unknown> {
    if ('command' in args) throw new BridgeError('invalid_request', 'bash takes argv, an array of program and arguments; a shell command string is not accepted')
    onlyKeys('bash', args, ['argv', 'cwd', 'timeoutMs', 'idleTimeoutMs', 'outputLimitBytes', ...resourceLimits, 'memorySampleMs'])
    const { argv } = args
    if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === 'string')) {
      throw new BridgeError('invalid_request', 'bash.args.argv must be a non-empty array of strings')
    }
    if (argv.some((a: string) => a.includes('\0'))) throw new BridgeError('invalid_request', 'bash.args.argv must not contain NUL bytes')
    if (/[\s|&;<>()$`\\"'*?[\]{}~]/.test(argv[0]!)) {
      throw new BridgeError('invalid_request', `argv[0] ${JSON.stringify(argv[0])} looks like a shell command line; pass the program and each argument as separate argv items`)
    }
    const cwd = args.cwd ?? ''
    if (typeof cwd !== 'string') throw new BridgeError('invalid_request', 'bash.args.cwd must be a string relative to the workspace root')
    const { options } = this.start
    const spec: BashSpec = {
      argv: [...argv],
      cwd,
      limits: { timeoutMs: count(args, 'timeoutMs', options.timeoutMs ?? bridgeDefaults.timeoutMs), idleTimeoutMs: count(args, 'idleTimeoutMs', 0) },
      outputLimitBytes: count(args, 'outputLimitBytes', options.outputLimitBytes ?? bridgeDefaults.outputLimitBytes),
    }
    for (const name of resourceLimits) {
      const value = args[name]
      if (value === undefined) continue
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new BridgeError('invalid_request', `bash.args.${name} must be a positive integer`)
      spec.limits[name] = value
    }
    if (args.memorySampleMs !== undefined) {
      const value = args.memorySampleMs
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new BridgeError('invalid_request', 'bash.args.memorySampleMs must be a positive integer')
      if (spec.limits.memoryBytes === undefined) throw new BridgeError('invalid_request', 'bash.args.memorySampleMs needs bash.args.memoryBytes')
      spec.limits.memorySampleMs = value
    }

    let decision: ApprovalDecision
    try {
      decision = await (options.approval ?? defaultApproval)({ runId: this.start.runId, tool: 'bash', argv: [...spec.argv], cwd })
    } catch (error) {
      throw new BridgeError('approval_failed', `the approval hook failed, nothing ran: ${describe(error)}`)
    }
    if (decision?.decision === 'deny') {
      this.#record({ event: 'denied', detail: spec.argv[0]! })
      throw new BridgeError('approval_required', `command requires approval${decision.reason ? `: ${decision.reason}` : ''}; nothing ran`)
    }
    if (decision?.decision === 'pending') {
      const { approvalId } = decision
      if (typeof approvalId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(approvalId) || this.#pending.has(approvalId)) {
        throw new BridgeError('approval_failed', `the approval hook returned approval id ${JSON.stringify(approvalId)}, which is not a fresh [A-Za-z0-9_-] id; nothing ran`)
      }
      const approval: PendingApproval = { approvalId, argv: [...spec.argv], cwd, ...(decision.reason !== undefined && { reason: decision.reason }), decision: null, requestedAt: Date.now() }
      this.#pending.set(approvalId, { approval, spec })
      this.#record({ event: 'pending', detail: spec.argv[0]!, approvalId })
      throw new BridgeError('approval_pending', `command is waiting for approval ${approvalId}; nothing ran. Ask the user, then POST /approvals/${approvalId} with {"confirmed": <their answer>}`, {
        approvalId,
        argv: approval.argv,
        cwd,
        ...(approval.reason !== undefined && { reason: approval.reason }),
      })
    }
    if (decision?.decision !== 'allow') throw new BridgeError('approval_failed', `the approval hook returned ${JSON.stringify(decision)}; nothing ran`)
    return this.#run(spec)
  }

  /**
   * Answers a pending approval once: it is gone after this call whatever the answer. The command runs only if the agent
   * reports the user confirmed and the host recorded the same answer through `decide`; a claim alone runs nothing.
   */
  async #resolve(approvalId: string, body: unknown): Promise<unknown> {
    if (!isObject(body) || typeof body.confirmed !== 'boolean' || Object.keys(body).length !== 1) {
      throw new BridgeError('invalid_request', 'an approval answer is {"confirmed": true | false}')
    }
    const entry = this.#pending.get(approvalId)
    if (!entry) throw new BridgeError('approval_unknown', `no pending approval ${approvalId} in agent run ${this.start.runId}; it was answered already or never existed, nothing ran`)
    this.#pending.delete(approvalId)
    const { approval, spec } = entry
    const program = spec.argv[0]!
    if (!body.confirmed || approval.decision === 'deny') {
      this.#record({ event: 'denied', detail: `${program}: declined by the user`, approvalId })
      throw new BridgeError('approval_required', `the user declined ${program}; nothing ran`, { approvalId, declined: true })
    }
    if (approval.decision !== 'allow') {
      this.#record({ event: 'denied', detail: `${program}: confirmed without the host's approval`, approvalId })
      throw new BridgeError('approval_required', `approval ${approvalId} has no answer from the user through the host; nothing ran`, { approvalId, declined: false })
    }
    this.#record({ event: 'approved', detail: program, approvalId })
    return this.#run(spec)
  }

  async #run(spec: BashSpec): Promise<unknown> {
    const requested = resourceLimits.filter((name) => spec.limits[name] !== undefined)
    let outcome: BashOutcome
    try {
      outcome = await this.start.bash(spec)
    } catch (error) {
      const code = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'start_failed'
      const message = describe(error).replace(`${code}: `, '')
      if (code === 'limit_unavailable') {
        // The Executor's message names every limit it could not set.
        const unavailable = requested.filter((name) => message.includes(name)).map((name) => ({ limit: name, requested: spec.limits[name]! }))
        throw new BridgeError('limit_unavailable', message, { ...unavailable[0], unavailable })
      }
      throw new StartFailure(code, message, runtimeConflicts.has(code) ? 409 : 422)
    }
    const { exit, stdout, stderr } = outcome
    const result = {
      runId: outcome.runId,
      exit,
      signal: 'signal' in exit ? (exit.signal ?? null) : null,
      stdout: stdout.text ?? '',
      stderr: stderr.text ?? '',
      truncated: { stdout: stdout.truncated, stderr: stderr.truncated },
      bytes: { stdout: stdout.bytes, stderr: stderr.bytes },
      limits: { ...spec.limits, outputLimitBytes: spec.outputLimitBytes },
      memory: outcome.memory,
    }
    if (exit.kind === 'limit') {
      const value = spec.limits[exit.limit]
      const how = exit.limit === 'memoryBytes' ? `stopped (${exit.signal ?? 'exited during the grace period'}) when its process group reached ${outcome.memory?.peakRssBytes} bytes RSS,` : `killed by ${exit.signal}`
      throw new BridgeError('limit_exceeded', `command was ${how} for exceeding ${exit.limit}=${value}; raise bash.args.${exit.limit} or make the command do less work`, {
        limit: exit.limit,
        requested: value,
        ...result,
      })
    }
    if (exit.kind === 'limit-unavailable') {
      const value = spec.limits[exit.limit]!
      throw new BridgeError('limit_unavailable', `${exit.reason}; the command was stopped`, {
        limit: exit.limit,
        requested: value,
        unavailable: [{ limit: exit.limit, requested: value }],
        reason: exit.reason,
        ...result,
      })
    }
    return result
  }
}

/** A nested command that did not start, with the Executor's or Runtime's own code. */
class StartFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

function failure(error: unknown): Response {
  if (error instanceof BridgeError) {
    return Response.json({ ok: false, error: { code: error.code, message: error.message, ...error.extra } }, { status: statusOf[error.code] })
  }
  if (error instanceof StartFailure) return Response.json({ ok: false, error: { code: error.code, message: error.message } }, { status: error.status })
  return Response.json({ ok: false, error: { code: 'internal_error', message: describe(error) } }, { status: 500 })
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function onlyKeys(tool: string, args: Record<string, unknown>, allowed: string[]): void {
  const extra = Object.keys(args).filter((key) => !allowed.includes(key))
  if (extra.length > 0) throw new BridgeError('invalid_request', `${tool}.args has unknown field ${extra.join(', ')}; allowed: ${allowed.join(', ')}`)
}

function count(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key]
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new BridgeError('invalid_request', `bash.args.${key} must be a non-negative integer`)
  return value
}
