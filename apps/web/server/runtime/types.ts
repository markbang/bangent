import type { Exit, RunSpec } from '../executor'
import type { HistoryEntry, SessionId, WorkspaceId } from '../workspace'

export interface RuntimeStart {
  workspace: WorkspaceId
  projectRoot: string
  /** Passed to `Workspace.bind`; default `'runtime'`. */
  holder?: SessionId
  spec: Omit<RunSpec, 'projectRoot'>
}

export type RuntimeRunStatus = 'running' | 'posting' | 'ended' | 'interrupted' | 'aborted'

export interface OutputCount {
  bytes: number
  truncated: boolean
}

export interface RuntimeRunInfo {
  id: string
  workspace: WorkspaceId
  /** `null` only if the runtime stopped before the executor's run id was recorded, or the start failed. */
  executorRunId: string | null
  status: RuntimeRunStatus
  preCheckpoint: number | null
  postCheckpoint: number | null
  /** The post checkpoint exists and the command ended in a way that leaves the project complete. */
  postTrusted: boolean
  postError?: string
  /** Why `executor.start` failed, for `aborted`. */
  startError?: string
  /** For a run found unfinished at startup: what happened and which checkpoint the project went back to. */
  recovery?: { reason: string; rewoundTo: number | null; rewindSeq: number | null }
  exit: Exit | null
  stdout: OutputCount
  stderr: OutputCount
  rewindable: { before: boolean; after: boolean }
  startedAt: number
  endedAt: number | null
}

export interface RuntimeRun {
  readonly id: string
  /** Resolves with the command's exit once the post checkpoint has been attempted. */
  readonly exit: Promise<Exit>
  info(): RuntimeRunInfo
  cancel(): Promise<Exit>
}

export interface Runtime {
  start(request: RuntimeStart): Promise<RuntimeRun>
  get(id: string): RuntimeRunInfo | undefined
  rewind(id: string, to: 'before' | 'after'): Promise<HistoryEntry>
  close(): Promise<void>
}
