export type RuntimeErrorCode = 'workspace_running' | 'invalid_start' | 'run_not_found' | 'not_rewindable' | 'runtime_closed' | 'recovery_failed'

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
