import type { Writable } from 'node:stream'
import type { Exit, RunSpec } from '../executor'
import type { HistoryEntry, SessionId, WorkspaceId } from '../workspace'
import type { ToolBridge } from './bridge'
import type { FileTree } from './files'

export interface RuntimeStart {
  workspace: WorkspaceId
  projectRoot: string
  /** Passed to `Workspace.bind`; default `'runtime'`. */
  holder?: SessionId
  /** The account the workspace belongs to, passed to `Workspace.bind`; unset when the caller knows none. */
  owner?: string
  /** `agent-host` is a long-lived run that holds the workspace's lease; default `command`. */
  mode?: RuntimeMode
  /** For a command started by a running agent-host run: its id. Same workspace, project root and holder. */
  parentRunId?: string
  /**
   * The chat's layer over the main folder, which `projectRoot` holds and the checkpoints keep: an agent host runs in the main
   * folder itself, a command sees the main folder with the layer on top, and the file tools read and write that same view.
   */
  layer?: RuntimeLayer
  spec: Omit<RunSpec, 'projectRoot' | 'overlay'>
}

/** A chat's writable layer over the main folder (ADR 0010). */
export interface RuntimeLayer {
  /** The main folder. */
  readonly main: string
  /** The layer's changes, in overlayfs' upper-directory format. */
  readonly upper: string
  /** overlayfs' work directory, on the file system of `upper`. */
  readonly work: string
  /** The file tools' tree: the main folder through the layer. */
  tree(readRoots: readonly string[]): FileTree
  /** Held while a command has the layer mounted; the main folder is changed only while no command holds it. */
  mounted(): Promise<() => void>
  /** After a command exits and before its post checkpoint, so the checkpoint keeps what it records. */
  afterCommand(startedAt: number): void
}

export type RuntimeMode = 'command' | 'agent-host'

/** The agent-host run that holds a workspace; commands of its holder run nested under it, one at a time. */
export interface RuntimeLease {
  workspace: WorkspaceId
  runId: string
  holder: SessionId
  projectRoot: string
  acquiredAt: number
}

export type RuntimeRunStatus = 'running' | 'posting' | 'ended' | 'interrupted' | 'aborted'

export interface OutputCount {
  bytes: number
  truncated: boolean
}

export interface ProtocolCount {
  bytes: number
  messages: number
  truncated: boolean
  error: string | null
}

export interface RuntimeRunInfo {
  id: string
  workspace: WorkspaceId
  mode: RuntimeMode
  parentRunId: string | null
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
  /** The protocol stream's counts, if the run had one; `stdout`/`stderr` count display output only. */
  protocol: ProtocolCount | null
  rewindable: { before: boolean; after: boolean }
  startedAt: number
  endedAt: number | null
}

export interface RuntimeRun {
  readonly id: string
  /** Resolves with the command's exit once the post checkpoint has been attempted. */
  readonly exit: Promise<Exit>
  /** The process's stdin with `spec.stdin: 'pipe'`, else `null`. */
  readonly stdin: Writable | null
  /** The agent-host run's tool endpoint, closed when the run ends; `null` for a command. */
  readonly bridge: ToolBridge | null
  info(): RuntimeRunInfo
  cancel(): Promise<Exit>
}

export interface Runtime {
  start(request: RuntimeStart): Promise<RuntimeRun>
  get(id: string): RuntimeRunInfo | undefined
  children(parentRunId: string): RuntimeRunInfo[]
  lease(workspace: WorkspaceId): RuntimeLease | undefined
  rewind(id: string, to: 'before' | 'after'): Promise<HistoryEntry>
  close(): Promise<void>
}
