import type { Capabilities, Runtime } from './capabilities'
export const chunkSize = 1024 * 1024
export const batchFiles = 128
export const batchBytes = chunkSize / 2
export type Upload = { path: string; data: string }
export type Entry = { path: string; hash: string; size: number; executable?: boolean }
export type Storage = { id: string; kind: 'volume'; quotaBytes: number; readOnly: false }
  | { id: string; kind: 'directory'; readOnly: boolean }
// Missing on single-task clients; null explicitly opts in to dynamic slots.
export function slotLimit(slots?: number | null): number { return slots === null ? Infinity : slots ?? 1 }
export type Profile = { runtime?: Runtime; slots?: number | null; name: string; platform: string; arch: string; executor?: 'host' | 'docker'; environment?: boolean; piHome?: boolean; gpu: boolean; storage: Array<Storage> }
export type Selection = { nodeId: string | null; gpu: boolean; storage: Array<string> }
export type RunInput = { requires?: Capabilities; prefers?: Capabilities; sessionId?: string; project: string; jobId: string; command: string; nodeId?: string; gpu?: boolean }
// Only definite pre-dispatch failures. An RPC exception is not proof the command didn't run.
export type Rejection = {
  rejected: 'capability' | 'invalid-input' | 'job-conflict' | 'unpaired' | 'selection' | 'offline' | 'busy' | 'gpu' | 'storage'
    | 'home-version' | 'environment-version' | 'home-unavailable' | 'environment-unavailable'
}
export type Job = {
  jobId: string
  project: string
  nodeId: string
  state: 'queued' | 'starting' | 'running' | 'stopping' | 'succeeded' | 'failed' | 'stopped' | 'interrupted'
  createdAt: number
  updatedAt: number
  exitCode: number | null
  error?: string
}
export type Volume = {
  nodeId: string
  storage: string
  project: string
  path: string
  op: 'read' | 'write' | 'delete'
  offset?: number
  final?: boolean
  data?: Uint8Array
}
export type VolumeRequest = Omit<Volume, 'data'> & { data?: string }
export type PiMount = Array<{ path: string; data: string; executable: boolean }>
export type Launch = {
  task?: { kind: 'exec'; version: 1; requires?: Capabilities }
  slot?: number
  piHome?: PiMount
  type: 'launch'
  jobId: string
  project: string
  gpu: boolean
  storage: Array<string>
  files: Array<Entry>
  manifest?: { token: string; base?: string; removed?: Array<string> }
  batch?: boolean
  command: string
  environment?: Record<string, string>
}
export type Operation =
  | { type: 'readBatch'; paths: Array<string> }
  | { type: 'stageBatch'; files: Array<Upload> }
  | { type: 'read'; path: string; offset: number }
  | { type: 'stage'; path: string; offset: number; data: string }
  | { type: 'output'; text: string; reset?: boolean }
  | { type: 'finish'; exitCode: number; changes: Array<Entry>; removed: Array<string> }
  | { type: 'fail'; reason: 'files' | 'storage' | 'sandbox' | 'lost' | 'stopped' }
export type Call = Operation & { jobId: string; seq: number }
export type TaskUsage = { cpu: number; used: number }
export type Metrics = TaskUsage & { total: number; cores?: number; tasks: Array<TaskUsage & { jobId: string }> }
export type Assignment = { slot?: number; jobId: string; seq: number; stopping: boolean }
export type Telemetry = { type: 'telemetry'; scope: 'node' | 'job'; jobId?: string; values: Record<string, number> }
export type MachineMessage = Call | Telemetry | { type: 'drain' } | { type: 'metrics'; sample: Metrics } | { type: 'hello'; profile: Profile; manifest?: boolean; batch?: boolean }
  | { type: 'volumeResult'; id: string; data?: string; error?: string }
export type RelayMessage = Launch
  | { type: 'drained' }
  | { type: 'welcome'; capabilities?: Capabilities; active: Assignment | null; assignments?: Array<Assignment> }
  | { type: 'stop'; jobId: string }
  | { type: 'reply'; jobId: string; seq: number; data?: string; error?: string }
  | { type: 'volume'; id: string; request: VolumeRequest }

// Execution policy belongs to the device, never to a job. Check both ends of the wire.
const reserved = new Set([
  '__PROTO__', 'CONSTRUCTOR', 'PROTOTYPE', '_', 'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'CDPATH',
  'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LANGUAGE', 'LOCPATH', 'GCONV_PATH', 'NLSPATH', 'TZDIR', 'ENV', 'IFS', 'SHELLOPTS',
  'SHLVL', 'POSIXLY_CORRECT', 'GLOBIGNORE', 'PROMPT_COMMAND', 'PS0', 'PS1', 'PS2', 'PS3', 'PS4', 'HISTFILE', 'HISTCONTROL',
  'DIRSTACK', 'GROUPS', 'EUID', 'UID', 'PPID', 'RANDOM', 'SRANDOM', 'SECONDS', 'LINENO', 'FUNCNAME', 'PIPESTATUS',
  'OPTARG', 'OPTIND', 'HOSTNAME', 'HOSTTYPE', 'MACHTYPE', 'OSTYPE', 'EPOCHSECONDS', 'EPOCHREALTIME', 'BASH', 'BASHOPTS',
  'BASHPID', 'PYTHONHOME', 'PYTHONPATH', 'PYTHONSTARTUP', 'PERL5OPT', 'PERL5LIB', 'RUBYOPT', 'RUBYLIB', 'NODE_OPTIONS',
  'NODE_PATH', 'NODE_EXTRA_CA_CERTS', 'NODE_REPL_HISTORY', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_COMPILE_CACHE',
  'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'GIT_EXEC_PATH', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS',
])
const reservedPrefix = /^(?:BANGENT|BASH|LD|DYLD|LC|DOCKER|BUILDKIT|BUILDX|BUN|GIT_CONFIG)_/
const utf8 = new TextEncoder()

export function validCommandVariable(name: string, value: string): boolean {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) { return false }
  const key = name.toUpperCase()
  return !reserved.has(key) && !reservedPrefix.test(key) && typeof value === 'string' && value.length > 0 && value.length <= 4096
    && !/[\0\r\n\p{Cs}]/u.test(value) && utf8.encode(value).byteLength <= 4096
}

export function validCommandEnvironment(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    return false
  }
  const entries = Object.entries(value)
  return entries.length <= 32 && entries.every(([key, item]) => typeof item === 'string' && validCommandVariable(key, item))
}

export function storageId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(id)
}

export function encode(data: Uint8Array): string {
  let text = ''
  for (let i = 0; i < data.length; i += 16_384) {
    text += String.fromCharCode(...data.subarray(i, i + 16_384))
  }
  return btoa(text)
}

export function decode(data: string): Uint8Array {
  if (typeof data !== 'string' || data.length > 4 * Math.ceil(chunkSize / 3)) { throw new Error('Chunk too large') }
  const binary = atob(data)
  if (binary.length > chunkSize) { throw new Error('Chunk too large') }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) { bytes[index] = binary.charCodeAt(index) }
  return bytes
}
