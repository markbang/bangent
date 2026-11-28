export type WorkspaceId = string
export type SessionId = string

export type Tier = 'reflink' | 'hardlink' | 'copy'

export interface Workspace {
  probe(projectRoot: string): Promise<WorkspaceProbe>
  /** `owner`: the account the workspace belongs to, when known; recorded on first bind, refused if another account owns it. */
  bind(id: WorkspaceId, projectRoot: string, holder: SessionId, owner?: string): Promise<Binding>
  checkpoint(b: Binding, reason: CheckpointReason): Promise<HistoryEntry>
  restore(b: Binding, seq: number, paths: string[]): Promise<HistoryEntry>
  rewind(b: Binding, seq: number): Promise<HistoryEntry>
  history(id: WorkspaceId): Promise<HistoryEntry[]>
  verify(id: WorkspaceId, seq: number): Promise<VerifyReport>
  gc(policy: GcPolicy): Promise<GcReport>
  forget(id: WorkspaceId): Promise<void>
}

export interface WorkspaceProbe {
  tier: Tier
  sameFilesystem: boolean
  atomicSwitch: 'exchange' | 'two-step'
  parentWritable: boolean
}

export interface Binding {
  readonly workspace: WorkspaceId
  readonly root: string
  readonly holder: SessionId
  setCommandsRunning(running: boolean): void
  release(): Promise<void>
}

export type CheckpointReason = 'turn-end' | 'before-approved-command' | 'before-rewind' | 'manual'

export type SkippedKind = 'socket' | 'fifo' | 'device' | 'reparse-point'

export interface HistoryEntry {
  workspace: WorkspaceId
  seq: number
  kind: 'checkpoint' | 'restore' | 'rewind'
  reason?: CheckpointReason
  from?: number
  tier: Tier
  files: number
  bytesCopied: number
  durationMs: number
  skipped: { path: string; kind: SkippedKind }[]
  policy: ExclusionPolicy
  pruned: number
  notMaterialised?: number
  createdAt: string
}

export interface ExclusionPolicy {
  source: 'default' | 'config'
  exclude: string[]
  respectGitignore: boolean
  configSha256?: string
}

export interface VerifyReport {
  seq: number
  ok: boolean
  mismatched: string[]
  missing: string[]
}

export interface GcPolicy {
  keepPerWorkspace: number
}

export interface GcReport {
  deleted: { workspace: WorkspaceId; seq: number }[]
  kept: number
  inUse: { workspace: WorkspaceId; seq: number }[]
  /** Snapshot directories without a history row, and packs that no kept or in-use snapshot references. */
  orphansRemoved: number
}

export const defaultGcPolicy: GcPolicy = { keepPerWorkspace: 20 }
