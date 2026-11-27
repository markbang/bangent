import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { type ExecutorOptions, type Exit, type LocalExecutor, openExecutor, type Run } from '../executor'
import { type Binding, type HistoryEntry, type LocalWorkspace, openWorkspace, type SessionId, type WorkspaceId, type WorkspaceOptions } from '../workspace'
import { describe, RuntimeError } from './errors'
import { type RunRow, RuntimeStore } from './store'
import type { Runtime, RuntimeRun, RuntimeRunInfo, RuntimeStart } from './types'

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
  /** Workspaces with a run or a rewind in flight; a second operation is rejected, never queued. */
  readonly #busy = new Map<WorkspaceId, 'run' | 'rewind'>()
  readonly #bindings = new Map<WorkspaceId, Binding>()
  readonly #pending = new Set<Promise<unknown>>()
  #closed = false
  recovered: RecoveryReport = []

  constructor(
    readonly workspace: LocalWorkspace,
    readonly executor: LocalExecutor,
    readonly store: RuntimeStore,
  ) {}

  /**
   * A run left `running` whose command did not finish is `interrupted`: the project goes back to its pre checkpoint and no post is taken.
   * A run whose command had finished (`posting`, or an executor exit was recorded) keeps the project as the command left it, without a post.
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
      const reason =
        row.executor_run_id === null
          ? 'the runtime stopped before the executor run was recorded; the command may have started'
          : 'the runtime stopped while the command was running'
      let rewindSeq: number | null = null
      if (row.pre_seq !== null) {
        try {
          const binding = await this.#bind(row.workspace, row.project_root, row.holder)
          rewindSeq = (await this.workspace.rewind(binding, row.pre_seq)).seq
        } catch (error) {
          throw new RuntimeError(
            'recovery_failed',
            `run ${row.id} in workspace ${row.workspace} was interrupted and the project at ${row.project_root} could not be rewound to checkpoint ${row.pre_seq}: ${describe(error)}. The run stays unfinished; fix the cause and start the runtime again`,
            { cause: error },
          )
        }
      }
      this.store.recover(row.id, {
        status: 'interrupted',
        exit,
        postError: `no post checkpoint: ${reason}`,
        recovery: { reason, rewoundTo: row.pre_seq, rewindSeq },
        endedAt: Date.now(),
      })
      this.recovered.push({ id: row.id, workspace: row.workspace, status: 'interrupted', rewoundTo: row.pre_seq })
    }
  }

  async start(request: RuntimeStart): Promise<RuntimeRun> {
    this.#open()
    const { workspace } = request
    this.#claim(workspace, 'run')
    const holder = request.holder ?? defaultHolder
    let id: string
    let run: Run
    let binding: Binding
    try {
      binding = await this.#bind(workspace, request.projectRoot, holder)
      const pre = await this.workspace.checkpoint(binding, 'before-approved-command')
      id = randomUUID()
      this.store.insert({ id, workspace, project_root: binding.root, holder, pre_seq: pre.seq, started_at: Date.now() })
      binding.setCommandsRunning(true)
      try {
        run = await this.executor.start({ ...request.spec, projectRoot: binding.root })
      } catch (error) {
        binding.setCommandsRunning(false)
        this.store.abort(id, Date.now(), describe(error))
        throw error
      }
      this.store.setExecutorRun(id, run.id)
    } catch (error) {
      this.#busy.delete(workspace)
      throw error
    }
    const exit = this.#track(this.#finish(id, run, binding).finally(() => this.#busy.delete(workspace)))
    return {
      id,
      exit,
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
    return exit
  }

  get(id: string): RuntimeRunInfo | undefined {
    const row = this.store.get(id)
    return row ? this.#info(row) : undefined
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

  /** Terminates running commands (their exit is `closed`), waits for their post checkpoints, then closes. Bindings stay held, as across a restart. */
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
    return {
      id: row.id,
      workspace: row.workspace,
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

  #claim(workspace: WorkspaceId, op: 'run' | 'rewind'): void {
    const current = this.#busy.get(workspace)
    if (current) throw new RuntimeError('workspace_running', `workspace ${workspace} has a ${current} in progress; ${op === 'run' ? 'start' : 'rewind'} again after it ends`)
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
