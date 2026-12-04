/**
 * The wire between the agent, where Pi thinks, and the sandbox, where Pi's tools act (ADR 0019, ADR 0022). Every request is a POST with a
 * JSON body and `Authorization: Bearer <token>`. An operation that fails answers 422 with `{ error }`, carrying the
 * filesystem's `code` (`ENOENT`, `EACCES`, …) so Pi's tools report it as they would locally.
 */

export const sandboxPaths = {
  health: '/health',
  exec: '/exec',
  kill: '/exec/kill',
  read: '/fs/read',
  fs: '/fs',
  tool: '/tool',
} as const

export type SandboxError = { message: string; code?: string }

/** A command run with the sandbox's shell in `cwd`. `env` adds to the sandbox's own environment; it never replaces it. */
export type ExecRequest = { command: string; cwd: string; timeout?: number; env?: Record<string, string> }

/**
 * `/exec` starts job `id` with `command`, or follows it if it exists. With `attach` it only follows: an unknown job answers an
 * `ENOJOB` error frame. Output is read from byte `from` (default 0). Closing the request stops the reading, not the job; only
 * `/exec/kill` stops it (ADR 0020).
 */
export type JobRequest = ExecRequest & { id: string; attach?: boolean; from?: number }

/** `/exec` answers newline-delimited frames: output as it comes (base64), then one exit or error frame. */
export type ExecFrame = { out: string } | { exit: number | null } | { error: SandboxError }

export type ReadRequest = { path: string }

export type FsRequest =
  | { op: 'write'; path: string; content: string }
  | { op: 'mkdir'; path: string }
  | { op: 'access'; path: string; write?: boolean }
  | { op: 'stat'; path: string }
  | { op: 'readdir'; path: string }
  | { op: 'exists'; path: string }
  | { op: 'mime'; path: string }

export type FsResult = {
  write: null
  mkdir: null
  access: null
  stat: { directory: boolean }
  readdir: Array<string>
  exists: boolean
  mime: string | null
}

/** Pi's own search tools, run in the sandbox as they would run locally; they spawn ripgrep and fd there. */
export type ToolName = 'grep' | 'find'
export type ToolRequest = { name: ToolName; cwd: string; params: unknown }
export type ToolResult = { content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>; details?: unknown }
