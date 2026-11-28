export type ExecutorErrorCode =
  | 'invalid_argv'
  | 'invalid_env'
  | 'invalid_limits'
  | 'invalid_stdio'
  | 'project_root_invalid'
  | 'cwd_outside_project'
  | 'cwd_missing'
  | 'cwd_not_directory'
  | 'command_not_found'
  | 'limit_unavailable'
  | 'spawn_failed'
  | 'executor_unavailable'
  | 'executor_closed'
  | 'runtime_busy'
  | 'unsupported_platform'

export class ExecutorError extends Error {
  readonly code: ExecutorErrorCode

  constructor(code: ExecutorErrorCode, message: string, options?: { cause?: unknown }) {
    super(`${code}: ${message}`, options)
    this.name = 'ExecutorError'
    this.code = code
  }
}

export function errnoOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined
}
