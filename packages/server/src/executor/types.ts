import type { Writable } from 'node:stream'

export type Stream = 'stdout' | 'stderr'

export interface Limits {
  /** Wall-clock limit from start; 0 means none. */
  timeoutMs: number
  /** Ends the run when it writes no display bytes and completes no protocol message for this long; input does not count. 0 or absent means none. */
  idleTimeoutMs?: number
  /** `RLIMIT_CPU` soft limit (hard = soft + 1), per process and inherited by children: `SIGXCPU` at the limit, `SIGKILL` one second later. */
  cpuSeconds?: number
  /**
   * Combined resident memory (`VmRSS`) of every process in the run's group, sampled every `memorySampleMs`: past it the group is
   * terminated and the exit is `limit` / `memoryBytes`. `RLIMIT_AS` is set as a backstop above it (`memoryBackstopBytes`).
   */
  memoryBytes?: number
  /** Sampling interval for `memoryBytes`; default 250. A spike shorter than one interval can be missed. */
  memorySampleMs?: number
}

export interface RunSpec {
  /** Executable and arguments, passed to `execve` as is; never joined into a shell string. */
  argv: string[]
  /** Absolute path of the project directory. */
  projectRoot: string
  /** Relative to `projectRoot`; `''` is the root. */
  cwd: string
  /** Applied on top of the inherited environment: a string sets the variable, `null` removes it. */
  env?: Record<string, string | null>
  limits: Limits
  /** Per-stream cap on captured bytes; defaults to the executor's. */
  outputLimitBytes?: number
  /** Called with each captured chunk as it arrives, up to the cap. */
  onChunk?: (stream: Stream, data: Uint8Array) => void
  /** Called with each captured line (without its `\n`) as it completes; a final unterminated line is delivered at the end. */
  onLine?: (stream: Stream, line: string) => void
  /** `pipe` makes `Run.stdin` writable; ending it is end of input, not termination. Default `ignore`. */
  stdin?: 'pipe' | 'ignore'
  /** Reads one stream as newline-framed messages instead of display output. */
  protocol?: ProtocolSpec
  /**
   * Runs the command on a chat's layer: in its own mount namespace, `projectRoot` shows `upper`'s entries on top of its own
   * (an overlay mounted on `projectRoot`, gone when the command ends), and every write lands in `upper`. `cwd` is a directory
   * of that view. `work` is overlayfs' work directory, on the file system of `upper`.
   */
  overlay?: { upper: string; work: string }
}

export interface ProtocolSpec {
  stream: Stream
  /** One call per message, in order, with its bytes and without the trailing `\n`. */
  onMessage: (message: Uint8Array) => void
  /** Total bytes the stream may carry over the run; default 64 MiB. Past it, nothing more is delivered. */
  limitBytes?: number
  /** Called once when the stream exceeds `limitBytes` or ends inside a message; the unfinished message is dropped, never delivered. */
  onError?: (error: string) => void
}

export type TerminationReason = 'timeout' | 'idle-timeout' | 'cancel' | 'close' | 'memory-limit' | 'limit-unavailable'

/** Group termination: `SIGTERM` at `sigtermAt`, then `SIGKILL` at `sigkillAt` if anything in the group outlived the grace period. */
export interface Termination {
  reason: TerminationReason
  sigtermAt: number
  sigkillAt: number | null
  /** For `memory-limit`: the sample that crossed the limit. */
  memory?: { limitBytes: number; rssBytes: number; members: number }
  /** For `limit-unavailable`: why the limit could not be enforced. */
  error?: string
}

export type Exit =
  | { kind: 'exited'; code: number }
  | { kind: 'signaled'; signal: string }
  | { kind: 'limit'; limit: 'cpuSeconds'; signal: string }
  /** The group went past `memoryBytes` and was terminated; `signal` is how the leader ended, `null` if it exited with a code during the grace period. */
  | { kind: 'limit'; limit: 'memoryBytes'; signal: string | null }
  /** The run was stopped because a requested limit could not be enforced while it ran. */
  | { kind: 'limit-unavailable'; limit: 'memoryBytes'; reason: string; code: number | null; signal: string | null }
  | { kind: 'timeout' | 'cancelled' | 'closed'; code: number | null; signal: string | null }
  /** The runtime stopped before the run's exit was recorded; found on reopen. */
  | { kind: 'interrupted'; groupKilled: boolean }

export interface OutputInfo {
  /** Bytes the process wrote, including any past the cap. */
  bytes: number
  truncated: boolean
  /** Captured text; `null` once it is no longer held: output lives in memory only, for running runs and the last 100 ended ones. */
  text: string | null
}

export interface ProtocolInfo {
  stream: Stream
  /** Bytes the process wrote on the stream, framing included. */
  bytes: number
  messages: number
  truncated: boolean
  error: string | null
}

export interface MemoryInfo {
  limitBytes: number
  /** The `RLIMIT_AS` set on the run, above `limitBytes`. */
  backstopBytes: number
  sampleMs: number
  samples: number
  peakRssBytes: number
}

export interface RunInfo {
  id: string
  status: 'running' | 'ended'
  /** Also the process group id. */
  pid: number
  startedAt: number
  endedAt: number | null
  exit: Exit | null
  termination: Termination | null
  stdout: OutputInfo
  stderr: OutputInfo
  protocol: ProtocolInfo | null
  /** The memory sampler of a run with `memoryBytes`; `null` otherwise, and for a run read back from the store. */
  memory: MemoryInfo | null
}

export interface Run {
  readonly id: string
  readonly pid: number
  /** The process's stdin with `stdin: 'pipe'`, else `null`. */
  readonly stdin: Writable | null
  readonly exit: Promise<Exit>
  info(): RunInfo
  /** Terminates the group; idempotent. Resolves with the run's exit. */
  cancel(): Promise<Exit>
}

export type LimitAvailability = { mechanism: 'RLIMIT_CPU' | 'RLIMIT_AS'; max: number | null } | { unavailable: string }

export interface ExecutorProbe {
  kind: 'local'
  platform: NodeJS.Platform
  graceMs: number
  outputLimitBytes: number
  limits: { cpuSeconds: LimitAvailability; memoryBytes: LimitAvailability }
}

export interface ExecutorStartup {
  /** Runs left unfinished by an earlier runtime, now recorded as `interrupted`. */
  interrupted: { id: string; groupKilled: boolean }[]
}

export interface Executor {
  readonly kind: 'local'
  readonly startup: ExecutorStartup
  probe(): Promise<ExecutorProbe>
  start(spec: RunSpec): Promise<Run>
  get(id: string): RunInfo | undefined
  close(): Promise<void>
}
