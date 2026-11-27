import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { type ExecutorOptions, type Exit, type LocalExecutor, openExecutor, type Run } from '../executor'
import { type Binding, type HistoryEntry, type LocalWorkspace, openWorkspace, type SessionId, WorkspaceError, type WorkspaceId, type WorkspaceOptions } from '../workspace'
import { describe, RuntimeError } from './errors'
import { type RunRow, RuntimeStore } from './store'
import type { Runtime, RuntimeLease, RuntimeMode, RuntimeRun, RuntimeRunInfo, RuntimeStart } from './types'

export interface RuntimeOptions {
  /** Shared by the Workspace (`runtime.lock`, `workspace.sqlite`, `store/`), the Executor (`executor.*`) and the facade (`runtime.sqlite`). */
  dataDir: string
  workspace?: Omit<WorkspaceOptions, 'dataDir'>
  executor?: Omit<ExecutorOptions, 'dataDir'>
}

export type RecoveryReport = { id: string; workspace: WorkspaceId; status: 'ended' | 'interrupted'; rewoundTo: number | null }[]

const defaultHolder = 'runtime'

/** The post checkpoint is taken but does not describe a complete project: the group was killed from outside or by a resource limit. */
const untrustedExits: ReadonlySet<Exit['kind']> = new Set(['signaled', 'limit'])

type Operation = 'run' | 'rewind' | 'agent'
const operationNames: Record<Operation, string> = { run: 'a run', rewind: 'a rewind', agent: 'an agent-host run' }

/** A running agent-host run's hold on its workspace. Nested commands queue on `tail` and run one at a time on `binding`. */
type Lease = {
  runId: string
  holder: SessionId
  root: string
  binding: Binding
  tail: Promise<void>
  running: Set<Run>
  ending: boolean
}

type Launch = { mode: RuntimeMode; parentRunId: string | null; commandsRunning: boolean }

/** Opens Workspace, Executor and the run store on one data directory, and settles every run an earlier runtime left unfinished before returning. */
export async function openRuntime(options: RuntimeOptions): Promise<LocalRuntime> {
  const dataDir = resolve(options.dataDir)
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const workspace = await openWorkspace({ ...options.workspace, dataDir })
  let executor: LocalExecutor | undefined
  let store: RuntimeStore | undefined
  try {
    executor = await openExecutor({ ...options.executor, dataDir })
    store = new RuntimeStore(join(dataDir, 'runtime.sqlite'))
    const runtime = new LocalRuntime(workspace, executor, store)
    await runtime.recover()
    return runtime
  } catch (error) {
    await executor?.close()
    store?.close()
    workspace.close()
    throw error
  }
}

export class LocalRuntime implements Runtime {
  /** Workspaces with a run, a rewind or an agent-host run in flight; a second operation is rejected, never queued. */
  readonly #busy = new Map<WorkspaceId, Operation>()
  readonly #bindings = new Map<WorkspaceId, Binding>()
  readonly #leases = new Map<WorkspaceId, Lease>()
  readonly #pending = new Set<Promise<unknown>>()
  #closed = false
  recovered: RecoveryReport = []
  /** Leases an earlier runtime left behind, released during recovery. */
  releasedLeases: RuntimeLease[] = []

  constructor(
    readonly workspace: LocalWorkspace,
    readonly executor: LocalExecutor,
    readonly store: RuntimeStore,
  ) {}

  /**
   * A run left `running` whose command did not finish is `interrupted`: the project goes back to its pre checkpoint and no post is taken.
   * A run whose command had finished (`posting`, or an executor exit was recorded) keeps the project as the command left it, without a post.
   * An interrupted agent-host run is not rewound: its nested commands carry their own checkpoints. Every lease left behind is then released.
   */
  async recover(): Promise<void> {
    for (const row of this.store.unfinished()) {
      const recorded = row.exit ? (JSON.parse(row.exit) as Exit) : null
      const exit = recorded ?? (row.executor_run_id ? (this.executor.get(row.executor_run_id)?.exit ?? null) : null)
      const finished = exit !== null && exit.kind !== 'interrupted'
      if (finished) {
        const reason = row.status === 'posting' ? 'the runtime stopped during the post checkpoint' : 'the runtime stopped after the command exited, before the post checkpoint'
        this.store.recover(row.id, { status: 'ended', exit, postError: reason, recovery: { reason, rewoundTo: null, rewindSeq: null }, endedAt: Date.now() })
        this.recovered.push({ id: row.id, workspace: row.workspace, status: 'ended', rewoundTo: null })
        continue
      }
      const agent = row.mode === 'agent-host'
      const reason =
        row.executor_run_id === null
          ? 'the runtime stopped before the executor run was recorded; the command may have started'
          : agent
            ? 'the runtime stopped while the agent host was running'
            : 'the runtime stopped while the command was running'
      let rewindSeq: number | null = null
      const rewoundTo = agent ? null : row.pre_seq
      if (rewoundTo !== null) {
        try {
          const nested = row.parent_run_id !== null
          const binding = nested ? await this.workspace.bind(row.workspace, row.project_root, row.holder) : await this.#bind(row.workspace, row.project_root, row.holder)
          try {
            rewindSeq = (await this.workspace.rewind(binding, rewoundTo)).seq
          } finally {
            if (nested) await binding.release()
          }
        } catch (error) {
          throw new RuntimeError(
            'recovery_failed',
            `run ${row.id} in workspace ${row.workspace} was interrupted and the project at ${row.project_root} could not be rewound to checkpoint ${rewoundTo}: ${describe(error)}. The run stays unfinished; fix the cause and start the runtime again`,
            { cause: error },
          )
        }
      }
      this.store.recover(row.id, {
        status: 'interrupted',
        exit,
        postError: `no post checkpoint: ${reason}`,
        recovery: { reason, rewoundTo, rewindSeq },
        endedAt: Date.now(),
      })
      this.recovered.push({ id: row.id, workspace: row.workspace, status: 'interrupted', rewoundTo })
    }
    for (const lease of this.store.leases()) {
      try {
        await (await this.workspace.bind(lease.workspace, lease.projectRoot, lease.holder)).release()
      } catch (error) {
        throw new RuntimeError(
          'recovery_failed',
          `the lease of agent run ${lease.runId} on workspace ${lease.workspace} could not release its binding: ${describe(error)}. Fix the cause and start the runtime again`,
          { cause: error },
        )
      }
      this.store.releaseLease(lease.workspace, lease.runId)
      this.releasedLeases.push(lease)
    }
  }

  async start(request: RuntimeStart): Promise<RuntimeRun> {
    this.#open()
    const mode = request.mode ?? 'command'
    if (mode !== 'command' && mode !== 'agent-host') throw new RuntimeError('invalid_start', `mode must be 'command' or 'agent-host', got ${JSON.stringify(mode)}`)
    const holder = request.holder ?? defaultHolder
    const lease = this.#leases.get(request.workspace)
    if (lease) return this.#startNested(request, holder, lease)
    if (request.parentRunId !== undefined) {
      throw new RuntimeError('invalid_start', `run ${request.parentRunId} is not a running agent-host run in workspace ${request.workspace}; a nested command needs its parent's lease`)
    }
    return mode === 'agent-host' ? this.#startAgent(request, holder) : this.#startCommand(request, holder)
  }

  async #startCommand(request: RuntimeStart, holder: SessionId): Promise<RuntimeRun> {
    const { workspace } = request
    this.#claim(workspace, 'run')
    let started: { id: string; run: Run }
    let binding: Binding
    try {
      binding = await this.#bind(workspace, request.projectRoot, holder)
      started = await this.#launch(request, holder, binding, { mode: 'command', parentRunId: null, commandsRunning: true })
    } catch (error) {
      this.#busy.delete(workspace)
      throw error
    }
    const exit = this.#track(this.#finish(started.id, started.run, binding).finally(() => this.#busy.delete(workspace)))
    return this.#handle(started.id, started.run, exit)
  }

  /** Takes the lease with a binding of its own, released when the run ends; the run itself is not a running command. */
  async #startAgent(request: RuntimeStart, holder: SessionId): Promise<RuntimeRun> {
    const { workspace } = request
    this.#claim(workspace, 'agent')
    let started: { id: string; run: Run }
    let binding: Binding | undefined
    try {
      binding = await this.workspace.bind(workspace, request.projectRoot, holder)
      started = await this.#launch(request, holder, binding, { mode: 'agent-host', parentRunId: null, commandsRunning: false })
    } catch (error) {
      await binding?.release()
      this.#busy.delete(workspace)
      throw error
    }
    const lease: Lease = { runId: started.id, holder, root: binding.root, binding, tail: Promise.resolve(), running: new Set(), ending: false }
    this.#leases.set(workspace, lease)
    const exit = this.#track(this.#finishAgent(workspace, started.id, started.run, lease))
    return this.#handle(started.id, started.run, exit)
  }

  /** A command of the lease holder naming its agent-host parent: waits for the previous nested command, then runs as an ordinary command. */
  async #startNested(request: RuntimeStart, holder: SessionId, lease: Lease): Promise<RuntimeRun> {
    const { workspace } = request
    if (holder !== lease.holder) throw new WorkspaceError('workspace_busy', `workspace ${workspace} is held by session ${lease.holder} (agent run ${lease.runId})`)
    if (request.mode === 'agent-host' || request.parentRunId !== lease.runId) {
      throw new WorkspaceError('workspace_busy', `workspace ${workspace} is held by session ${lease.holder} for agent run ${lease.runId}; a command of that session must name it as parentRunId`)
    }
    if (canonical(request.projectRoot) !== lease.root) {
      throw new RuntimeError('invalid_start', `a nested command of agent run ${lease.runId} must use its project root ${lease.root}, not ${request.projectRoot}`)
    }
    if (lease.ending) throw new RuntimeError('invalid_start', `agent run ${lease.runId} has ended; its lease takes no more commands`)
    let done!: () => void
    const previous = lease.tail
    lease.tail = new Promise((resolve) => (done = resolve))
    await previous
    let started: { id: string; run: Run }
    try {
      this.#open()
      if (lease.ending) throw new RuntimeError('invalid_start', `agent run ${lease.runId} ended before this command's turn; nothing ran`)
      started = await this.#launch(request, holder, lease.binding, { mode: 'command', parentRunId: lease.runId, commandsRunning: true })
    } catch (error) {
      done()
      throw error
    }
    const { id, run } = started
    lease.running.add(run)
    if (lease.ending) void run.cancel()
    const exit = this.#track(
      this.#finish(id, run, lease.binding).finally(() => {
        lease.running.delete(run)
        done()
      }),
    )
    return this.#handle(id, run, exit)
  }

  /** Pre checkpoint, run row, then the executor start; a refused start is recorded `aborted` and rethrown. */
  async #launch(request: RuntimeStart, holder: SessionId, binding: Binding, launch: Launch): Promise<{ id: string; run: Run }> {
    const pre = await this.workspace.checkpoint(binding, 'before-approved-command')
    const id = randomUUID()
    this.store.insert({
      id,
      workspace: request.workspace,
      project_root: binding.root,
      holder,
      mode: launch.mode,
      parent_run_id: launch.parentRunId,
      pre_seq: pre.seq,
      started_at: Date.now(),
    })
    if (launch.commandsRunning) binding.setCommandsRunning(true)
    let run: Run
    try {
      run = await this.executor.start({ ...request.spec, projectRoot: binding.root })
    } catch (error) {
      if (launch.commandsRunning) binding.setCommandsRunning(false)
      this.store.abort(id, Date.now(), describe(error))
      if (launch.mode === 'agent-host') this.store.releaseLease(request.workspace, id)
      throw error
    }
    this.store.setExecutorRun(id, run.id)
    return { id, run }
  }

  #handle(id: string, run: Run, exit: Promise<Exit>): RuntimeRun {
    return {
      id,
      exit,
      stdin: run.stdin,
      info: () => this.get(id)!,
      cancel: async () => {
        await run.cancel()
        return exit
      },
    }
  }

  async #finish(id: string, run: Run, binding: Binding): Promise<Exit> {
    const exit = await run.exit
    binding.setCommandsRunning(false)
    await this.#post(id, exit, binding)
    return exit
  }

  /** After the agent host exits: cancel its running nested command, let the queue drain, post, then give the lease up whatever happened. */
  async #finishAgent(workspace: WorkspaceId, id: string, run: Run, lease: Lease): Promise<Exit> {
    const exit = await run.exit
    lease.ending = true
    try {
      for (const nested of lease.running) void nested.cancel()
      await lease.tail
      await this.#post(id, exit, lease.binding)
    } finally {
      this.store.releaseLease(workspace, id)
      this.#leases.delete(workspace)
      this.#busy.delete(workspace)
      await lease.binding.release()
    }
    return exit
  }

  async #post(id: string, exit: Exit, binding: Binding): Promise<void> {
    this.store.posting(id, exit)
    let seq: number | null = null
    let error: string | null = null
    try {
      seq = (await this.workspace.checkpoint(binding, 'manual')).seq
    } catch (e) {
      error = describe(e)
    }
    if (error === null && untrustedExits.has(exit.kind)) {
      error = `the command ended with ${exit.kind} (${'signal' in exit ? exit.signal : ''}); the post checkpoint may hold a partly written project`
    }
    this.store.end(id, Date.now(), { seq, trusted: seq !== null && !untrustedExits.has(exit.kind), error })
  }

  get(id: string): RuntimeRunInfo | undefined {
    const row = this.store.get(id)
    return row ? this.#info(row) : undefined
  }

  lease(workspace: WorkspaceId): RuntimeLease | undefined {
    return this.store.lease(workspace)
  }

  async rewind(id: string, to: 'before' | 'after'): Promise<HistoryEntry> {
    this.#open()
    const row = this.store.get(id)
    if (!row) throw new RuntimeError('run_not_found', `no run ${id}`)
    this.#claim(row.workspace, 'rewind')
    try {
      const info = this.#info(row)
      if (!info.rewindable[to]) {
        const why = to === 'before' ? 'it has no pre checkpoint' : info.postCheckpoint === null ? 'it has no post checkpoint' : 'its post checkpoint is not trusted'
        throw new RuntimeError('not_rewindable', `run ${id} cannot be rewound to ${to}: ${why}${info.postError ? ` (${info.postError})` : ''}`)
      }
      const seq = to === 'before' ? row.pre_seq! : row.post_seq!
      const binding = await this.#bind(row.workspace, row.project_root, row.holder)
      return await this.#track(this.workspace.rewind(binding, seq))
    } finally {
      this.#busy.delete(row.workspace)
    }
  }

  /** Terminates running commands and agent hosts (their exit is `closed`), waits for their post checkpoints and lease releases, then closes. Command bindings stay held, as across a restart. */
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    await this.executor.close()
    await Promise.allSettled([...this.#pending])
    this.store.close()
    this.workspace.close()
  }

  #info(row: RunRow): RuntimeRunInfo {
    const output = row.executor_run_id ? this.executor.get(row.executor_run_id) : undefined
    const settled = row.status === 'ended' || row.status === 'interrupted' || row.status === 'aborted'
    const trusted = row.post_trusted === 1
    const protocol = output?.protocol
    return {
      id: row.id,
      workspace: row.workspace,
      mode: row.mode,
      parentRunId: row.parent_run_id,
      executorRunId: row.executor_run_id,
      status: row.status,
      preCheckpoint: row.pre_seq,
      postCheckpoint: row.post_seq,
      postTrusted: trusted,
      ...(row.post_error !== null && { postError: row.post_error }),
      ...(row.start_error !== null && { startError: row.start_error }),
      ...(row.recovery !== null && { recovery: JSON.parse(row.recovery) }),
      exit: settled && row.exit ? (JSON.parse(row.exit) as Exit) : null,
      stdout: { bytes: output?.stdout.bytes ?? 0, truncated: output?.stdout.truncated ?? false },
      stderr: { bytes: output?.stderr.bytes ?? 0, truncated: output?.stderr.truncated ?? false },
      protocol: protocol ? { bytes: protocol.bytes, messages: protocol.messages, truncated: protocol.truncated, error: protocol.error } : null,
      rewindable: { before: settled && row.pre_seq !== null, after: settled && row.post_seq !== null && trusted },
      startedAt: row.started_at,
      endedAt: row.ended_at,
    }
  }

  /** One binding per workspace for the runtime's lifetime; a different holder or root gets the Workspace's own error. */
  async #bind(workspace: WorkspaceId, projectRoot: string, holder: SessionId): Promise<Binding> {
    const cached = this.#bindings.get(workspace)
    if (cached && cached.holder === holder && cached.root === canonical(projectRoot)) return cached
    const binding = await this.workspace.bind(workspace, projectRoot, holder)
    if (!cached) this.#bindings.set(workspace, binding)
    return binding
  }

  #claim(workspace: WorkspaceId, op: 'run' | 'rewind' | 'agent'): void {
    const current = this.#busy.get(workspace)
    if (current) throw new RuntimeError('workspace_running', `workspace ${workspace} has ${operationNames[current]} in progress; ${op === 'rewind' ? 'rewind' : 'start'} again after it ends`)
    this.#busy.set(workspace, op)
  }

  #track<T>(promise: Promise<T>): Promise<T> {
    this.#pending.add(promise)
    promise.then(
      () => this.#pending.delete(promise),
      () => this.#pending.delete(promise),
    )
    return promise
  }

  #open(): void {
    if (this.#closed) throw new RuntimeError('runtime_closed', 'the runtime is closed')
  }
}

function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}
