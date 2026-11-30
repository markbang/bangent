import type { ExecFrame, FsRequest, FsResult, SandboxError, ToolResult } from './wire'

// oxlint-disable-next-line quality/no-unsafe-dictionary-type -- Untrusted JSON fields must stay unknown until checked by the operation-specific guards.
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function stringMap(value: unknown): value is Record<string, string> {
  return record(value) && Object.values(value).every((item) => typeof item === 'string')
}

export function fsRequest(value: unknown): value is FsRequest {
  if (!record(value) || typeof value.path !== 'string') { return false }
  switch (value.op) {
    case 'write': return typeof value.content === 'string'
    case 'access': return value.write === undefined || typeof value.write === 'boolean'
    case 'mkdir': case 'stat': case 'readdir': case 'exists': case 'mime': return true
    default: return false
  }
}

export function fsResult<Op extends keyof FsResult>(op: Op, value: unknown): value is FsResult[Op] {
  switch (op) {
    case 'write': case 'mkdir': case 'access': return value === null
    case 'stat': return record(value) && typeof value.directory === 'boolean'
    case 'readdir': return Array.isArray(value) && value.every((name: unknown) => typeof name === 'string')
    case 'exists': return typeof value === 'boolean'
    case 'mime': return value === null || typeof value === 'string'
  }
  return false
}

export function sandboxError(value: unknown): value is SandboxError {
  return record(value) && typeof value.message === 'string' && (value.code === undefined || typeof value.code === 'string')
}

export function execFrame(value: unknown): value is ExecFrame {
  if (!record(value)) { return false }
  if ('out' in value) { return typeof value.out === 'string' }
  if ('exit' in value) { return value.exit === null || typeof value.exit === 'number' }
  return sandboxError(value.error)
}

export function toolResult(value: unknown): value is ToolResult {
  return record(value) && Array.isArray(value.content) && value.content.every((item: unknown) => record(item) && (
    (item.type === 'text' && typeof item.text === 'string') ||
    (item.type === 'image' && typeof item.data === 'string' && typeof item.mimeType === 'string')
  ))
}
