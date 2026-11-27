export type RuntimeErrorCode =
  | 'workspace_running'
  | 'invalid_start'
  | 'invalid_options'
  | 'run_not_found'
  | 'not_rewindable'
  | 'runtime_closed'
  | 'recovery_failed'
  | 'bridge_failed'

export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode

  constructor(code: RuntimeErrorCode, message: string, options?: { cause?: unknown }) {
    super(`${code}: ${message}`, options)
    this.name = 'RuntimeError'
    this.code = code
  }
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export type BridgeErrorCode =
  | 'unauthorized'
  | 'not_found'
  | 'method_not_allowed'
  | 'invalid_json'
  | 'invalid_request'
  | 'unknown_tool'
  | 'approval_required'
  | 'approval_pending'
  | 'approval_unknown'
  | 'approval_failed'
  | 'limit_unavailable'
  | 'limit_exceeded'
  | 'bridge_closed'
  | 'path_invalid'
  | 'path_absolute'
  | 'path_escape'
  | 'path_symlink_file'
  | 'path_symlink_dir'
  | 'path_protected'
  | 'not_a_directory'
  | 'not_a_file'
  | 'file_not_found'
  | 'file_too_large'
  | 'edit_no_match'
  | 'edit_ambiguous'
  | 'io_failed'

/** A tool request the bridge refused or could not serve; `message` carries no code prefix, the response pairs them. */
export class BridgeError extends Error {
  readonly code: BridgeErrorCode

  constructor(
    code: BridgeErrorCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
  }
}
