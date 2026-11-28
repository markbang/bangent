export type WorkspaceErrorCode =
  | 'invalid_workspace_id'
  | 'not_a_directory'
  | 'root_inside_data'
  | 'root_contains_data'
  | 'workspace_busy'
  | 'root_changed'
  | 'owner_mismatch'
  | 'not_bound'
  | 'workspace_bound'
  | 'commands_running'
  | 'checkpoint_config_invalid'
  | 'workspace_unstable'
  | 'checkpoint_failed'
  | 'checkpoint_not_found'
  | 'checkpoint_corrupt'
  | 'path_outside_project'
  | 'path_excluded'
  | 'path_not_restorable'
  | 'restore_failed'
  | 'parent_not_writable'
  | 'carry_conflict'
  | 'carry_failed'
  | 'switch_failed'
  | 'rewind_failed'
  | 'rewind_incomplete'
  | 'runtime_busy'
  | 'unsupported_platform'

export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode

  constructor(code: WorkspaceErrorCode, message: string, options?: { cause?: unknown }) {
    super(`${code}: ${message}`, options)
    this.name = 'WorkspaceError'
    this.code = code
  }
}

export function errnoOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
