export { WorkspaceError, type WorkspaceErrorCode } from './errors'
export { type HookDetail, type HookPoint, LocalWorkspace, openWorkspace, type StartupReport, type WorkspaceOptions } from './workspace'
export type {
  Binding,
  CheckpointReason,
  ExclusionPolicy,
  GcPolicy,
  GcReport,
  HistoryEntry,
  SessionId,
  Tier,
  VerifyReport,
  Workspace,
  WorkspaceId,
  WorkspaceProbe,
} from './types'
export { defaultGcPolicy } from './types'
