export type Stream = 'stdout' | 'stderr'

export interface Limits {
  /** Wall-clock limit from start; 0 means none. */
  timeoutMs: number
  /** `RLIMIT_CPU` soft limit (hard = soft + 1), per process and inherited by children: `SIGXCPU` at the limit, `SIGKILL` one second later. */
  cpuSeconds?: number
  /** `RLIMIT_AS`, soft = hard: caps virtual address space, which is stricter than resident memory. */
  memoryBytes?: number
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
}

export type TerminationReason = 'timeout' | 'cancel' | 'close'

/** Group termination: `SIGTERM` at `sigtermAt`, then `SIGKILL` at `sigkillAt` if anything in the group outlived the grace period. */
export interface Termination {
  reason: TerminationReason
  sigtermAt: number
  sigkillAt: number | null
}

export type Exit =
  | { kind: 'exited'; code: number }
  | { kind: 'signaled'; signal: string }
  | { kind: 'limit'; limit: 'cpuSeconds'; signal: string }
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
}

export interface Run {
  readonly id: string
  readonly pid: number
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
