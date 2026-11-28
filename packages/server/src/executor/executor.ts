import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { accessSync, constants, mkdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { errnoOf, ExecutorError } from './errors'
import { acquireLock, groupMembers, groupRss, hardLimits, type Lock, procLimits, procStat } from './native'
import { OutputCapture, ProtocolReader } from './output'
import { overlayArgv, overlayPathProblem } from './overlay'
import { lookup } from '../layer/view'
import { RunStore, type UnfinishedRun } from './store'
import type { Readable, Writable } from 'node:stream'
import type { Executor, ExecutorProbe, ExecutorStartup, Exit, Limits, MemoryInfo, Run, RunInfo, RunSpec, Termination, TerminationReason } from './types'
import { Watchdog } from './watchdog'

export interface ExecutorOptions {
  /** Private runtime directory: `executor.lock` and `executor.sqlite`. */
  dataDir: string
  /** Time between `SIGTERM` and `SIGKILL` when a run is terminated. Default 2000. */
  graceMs?: number
  /** Default per-stream cap on captured output. Default 1 MiB. */
  outputLimitBytes?: number
  /** Where the memory sampler reads process state. Default `/proc`. */
  procRoot?: string
}

const defaultGraceMs = 2000
const defaultOutputLimit = 1024 * 1024
const defaultProtocolLimit = 64 * 1024 * 1024
const toolPath = '/usr/bin:/bin:/usr/sbin:/sbin'
/** One sample scans every process on the host: about 5.5 ms of CPU with 235 processes, 2.2 % of a core per sampled run (docs/design/runtime.md M6). */
export const defaultMemorySampleMs = 250
/** How long a group with no live member waits for its leader's exit before the sampler reports the group vanished. */
const reapGraceMs = 200

/** `RLIMIT_AS` for a run with `memoryBytes`: far enough above it that a group can be seen at twice the limit before the kernel refuses an allocation. */
export function memoryBackstopBytes(memoryBytes: number): number {
  return Math.max(4 * memoryBytes, memoryBytes + 1024 ** 3)
}

/** Ended runs whose captured output stays queryable; older ones answer from the store without output. */
const retainedEndedRuns = 100

function findTool(name: string): string | undefined {
  return Bun.which(name, { PATH: `${process.env.PATH ?? ''}:${toolPath}` }) ?? undefined
}

const isCount = (value: unknown, min: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min

/** Opens the data directory, takes its lock and records runs an earlier runtime left unfinished as `interrupted`. */
export async function openExecutor(options: ExecutorOptions): Promise<LocalExecutor> {
  if (process.platform !== 'linux') {
    throw new ExecutorError('unsupported_platform', `the local executor is implemented for Linux; ${process.platform} is not supported in v0`)
  }
  const graceMs = options.graceMs ?? defaultGraceMs
  const outputLimitBytes = options.outputLimitBytes ?? defaultOutputLimit
  if (!isCount(graceMs, 0)) throw new ExecutorError('invalid_limits', `graceMs must be a non-negative integer, got ${graceMs}`)
  if (!isCount(outputLimitBytes, 0)) throw new ExecutorError('invalid_limits', `outputLimitBytes must be a non-negative integer, got ${outputLimitBytes}`)
  const setpriv = findTool('setpriv')
  if (!setpriv) throw new ExecutorError('executor_unavailable', 'setpriv (util-linux) is required for the parent-death signal and was not found on PATH')

  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 })
  const dataDir = realpathSync(options.dataDir)
  const lock = acquireLock(join(dataDir, 'executor.lock'))
  let store: RunStore | undefined
  try {
    store = new RunStore(join(dataDir, 'executor.sqlite'))
    const startup: ExecutorStartup = { interrupted: [] }
    for (const run of store.unfinished()) {
      const groupKilled = await reclaimGroup(run)
      store.interrupt(run.id, Date.now(), { kind: 'interrupted', groupKilled })
      startup.interrupted.push({ id: run.id, groupKilled })
    }
    const tools = { setpriv, prlimit: findTool('prlimit'), unshare: findTool('unshare'), mount: findTool('mount') }
    return new LocalExecutor(store, lock, new Watchdog(), tools, graceMs, outputLimitBytes, startup, options.procRoot ?? '/proc')
  } catch (error) {
    store?.close()
    lock.release()
    throw error
  }
}

/**
 * Kills what is left of a run from an earlier runtime. The group is ours if its leader still has the recorded start time,
 * or if the leader is gone and members of its session remain: a pid is not reused while it names a live process group.
 */
async function reclaimGroup(run: UnfinishedRun): Promise<boolean> {
  const leader = procStat(run.pid)
  if (leader && leader.state !== 'Z' && leader.startTicks !== run.pidStart) return false
  const members = groupMembers(run.pid).filter((m) => m.session === run.pid && (run.pidStart === null || m.startTicks >= run.pidStart))
  if (members.length === 0) return false
  signalGroup(run.pid, 'SIGKILL')
  for (let i = 0; i < 100 && groupMembers(run.pid).length > 0; i++) await Bun.sleep(20)
  if (groupMembers(run.pid).length > 0) throw new ExecutorError('executor_unavailable', `process group ${run.pid} of interrupted run ${run.id} survived SIGKILL`)
  return true
}

function signalGroup(pgid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pgid, signal)
    return true
  } catch (error) {
    if (errnoOf(error) === 'ESRCH') return false
    throw error
  }
}

/**
 * Sits between `prlimit` and the command when limits are requested: reports on fd 3, then waits on fd 4 while the
 * Executor reads the limits the process actually has. argv arrives as `"$@"` and is exec'd unchanged; fds 3 and 4 are closed first.
 */
const limitGate = 'printf r >&3; read -r go <&4; exec 3>&- 4<&-; [ "$go" = go ] || exit 125; exec "$@"'
const limitGateTimeoutMs = 5000

type RequestedLimits = { cpuSeconds?: { soft: number; hard: number }; memoryBytes?: { soft: number; hard: number } }

/** Lets the command start only if every requested limit is in place; otherwise kills the group and fails the start. */
async function passLimitGate(child: ChildProcess, requested: RequestedLimits): Promise<void> {
  const pid = child.pid!
  const report = child.stdio[3] as Readable
  const go = child.stdio[4] as Writable
  go.on('error', () => {})
  let stderr = ''
  const collect = (data: Buffer) => (stderr += data.toString())
  child.stderr!.on('data', collect)
  const names = Object.keys(requested).join(', ')
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    once(report, 'data').then(() => 'ready' as const),
    once(child, 'close').then(() => 'exited' as const),
    new Promise<'timeout'>((done) => (timer = setTimeout(() => done('timeout'), limitGateTimeoutMs))),
  ])
  clearTimeout(timer)

  let failure: string
  if (outcome === 'ready') {
    const actual = procLimits(pid)
    const missing = (Object.keys(requested) as (keyof RequestedLimits)[]).filter((name) => {
      const want = requested[name]!
      const got = actual?.[name]
      return !got || got.soft !== want.soft || got.hard !== want.hard
    })
    if (missing.length === 0) {
      child.stderr!.off('data', collect)
      go.end('go\n')
      return
    }
    failure = missing
      .map((name) => {
        const got = actual?.[name]
        const want = requested[name]!
        return `${name}: requested soft ${want.soft} / hard ${want.hard}, the process has soft ${got?.soft ?? 'unlimited'} / hard ${got?.hard ?? 'unlimited'}`
      })
      .join('; ')
  } else if (outcome === 'exited') {
    failure = `${names}: prlimit exited without applying them${stderr.trim() ? ` (${stderr.trim()})` : ''}`
  } else {
    failure = `${names}: prlimit did not hand over to the command within ${limitGateTimeoutMs} ms`
  }
  signalGroup(pid, 'SIGKILL')
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
  for (let i = 0; i < 100 && groupMembers(pid).length > 0; i++) await Bun.sleep(20)
  throw new ExecutorError('limit_unavailable', `${failure}; nothing ran`)
}

function validateArgv(argv: unknown): string[] {
  if (!Array.isArray(argv) || argv.length === 0) throw new ExecutorError('invalid_argv', 'argv must be a non-empty array of strings: [executable, ...args]')
  for (const [i, arg] of argv.entries()) {
    if (typeof arg !== 'string') throw new ExecutorError('invalid_argv', `argv[${i}] must be a string, got ${typeof arg}`)
    if (arg.includes('\0')) throw new ExecutorError('invalid_argv', `argv[${i}] contains a NUL byte`)
  }
  if (argv[0] === '') throw new ExecutorError('invalid_argv', 'argv[0] (the executable) must not be empty')
  return argv as string[]
}

function buildEnv(override: RunSpec['env']): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
  for (const [key, value] of Object.entries(override ?? {})) {
    if (key === '' || key.includes('=') || key.includes('\0')) throw new ExecutorError('invalid_env', `invalid environment variable name ${JSON.stringify(key)}`)
    if (value === null) delete env[key]
    else if (typeof value !== 'string' || value.includes('\0')) throw new ExecutorError('invalid_env', `environment variable ${key} must be a string without NUL bytes, or null to remove it`)
    else env[key] = value
  }
  return env
}

function validateLimits(limits: Limits | undefined): Limits {
  if (!limits || !isCount(limits.timeoutMs, 0)) throw new ExecutorError('invalid_limits', 'limits.timeoutMs is required: a non-negative integer, 0 for none')
  if (limits.idleTimeoutMs !== undefined && !isCount(limits.idleTimeoutMs, 0)) throw new ExecutorError('invalid_limits', `limits.idleTimeoutMs must be a non-negative integer, 0 for none, got ${limits.idleTimeoutMs}`)
  if (limits.cpuSeconds !== undefined && !isCount(limits.cpuSeconds, 1)) throw new ExecutorError('invalid_limits', `limits.cpuSeconds must be a positive integer, got ${limits.cpuSeconds}`)
  if (limits.memoryBytes !== undefined && !isCount(limits.memoryBytes, 1)) throw new ExecutorError('invalid_limits', `limits.memoryBytes must be a positive integer, got ${limits.memoryBytes}`)
  if (limits.memorySampleMs !== undefined) {
    if (!isCount(limits.memorySampleMs, 1)) throw new ExecutorError('invalid_limits', `limits.memorySampleMs must be a positive integer, got ${limits.memorySampleMs}`)
    if (limits.memoryBytes === undefined) throw new ExecutorError('invalid_limits', 'limits.memorySampleMs needs limits.memoryBytes')
  }
  return limits
}

function validateStdio(spec: RunSpec): number {
  if (spec.stdin !== undefined && spec.stdin !== 'pipe' && spec.stdin !== 'ignore') throw new ExecutorError('invalid_stdio', `stdin must be 'pipe' or 'ignore', got ${JSON.stringify(spec.stdin)}`)
  const protocol = spec.protocol
  if (protocol === undefined) return 0
  if (protocol.stream !== 'stdout' && protocol.stream !== 'stderr') throw new ExecutorError('invalid_stdio', `protocol.stream must be 'stdout' or 'stderr', got ${JSON.stringify(protocol.stream)}`)
  if (typeof protocol.onMessage !== 'function') throw new ExecutorError('invalid_stdio', 'protocol.onMessage must be a function')
  const limit = protocol.limitBytes ?? defaultProtocolLimit
  if (!isCount(limit, 1)) throw new ExecutorError('invalid_limits', `protocol.limitBytes must be a positive integer, got ${limit}`)
  return limit
}

/** The canonical directory the run starts in; nothing outside the canonical project root is accepted. */
function resolveCwd(projectRoot: string, cwd: string): string {
  if (typeof projectRoot !== 'string' || !isAbsolute(projectRoot)) throw new ExecutorError('project_root_invalid', `projectRoot must be an absolute path, got ${JSON.stringify(projectRoot)}`)
  let root: string
  try {
    root = realpathSync(projectRoot)
    if (!statSync(root).isDirectory()) throw new Error('not a directory')
  } catch (error) {
    throw new ExecutorError('project_root_invalid', `projectRoot ${projectRoot} is not an existing directory`, { cause: error })
  }
  if (typeof cwd !== 'string') throw new ExecutorError('cwd_outside_project', 'cwd must be a string relative to projectRoot')
  if (isAbsolute(cwd)) throw new ExecutorError('cwd_outside_project', `cwd ${JSON.stringify(cwd)} is absolute; it must be relative to projectRoot`)
  const inside = (path: string) => {
    const rel = relative(root, path)
    return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
  }
  const lexical = resolve(root, cwd)
  if (!inside(lexical)) throw new ExecutorError('cwd_outside_project', `cwd ${JSON.stringify(cwd)} leaves the project root`)
  let real: string
  try {
    real = realpathSync(lexical)
  } catch (error) {
    if (errnoOf(error) === 'ENOENT') throw new ExecutorError('cwd_missing', `cwd ${JSON.stringify(cwd)} does not exist in ${root}`)
    if (errnoOf(error) === 'ENOTDIR') throw new ExecutorError('cwd_not_directory', `cwd ${JSON.stringify(cwd)} is not a directory`)
    throw new ExecutorError('cwd_missing', `cwd ${JSON.stringify(cwd)} cannot be resolved: ${(error as Error).message}`, { cause: error })
  }
  if (!inside(real)) throw new ExecutorError('cwd_outside_project', `cwd ${JSON.stringify(cwd)} resolves to ${real}, outside the project root ${root}`)
  if (!statSync(real).isDirectory()) throw new ExecutorError('cwd_not_directory', `cwd ${JSON.stringify(cwd)} is not a directory`)
  return real
}

function resolveExecutable(name: string, cwd: string, env: Record<string, string>): string {
  if (name.includes('/')) {
    const path = resolve(cwd, name)
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch {}
    throw new ExecutorError('command_not_found', `${JSON.stringify(name)} is not an executable file (resolved to ${path})`)
  }
  const found = Bun.which(name, { PATH: env.PATH ?? '', cwd })
  if (!found) throw new ExecutorError('command_not_found', `${JSON.stringify(name)} was not found on the run's PATH`)
  return found
}

export class LocalExecutor implements Executor {
  readonly kind = 'local' as const
  private readonly runs = new Map<string, LocalRun>()
  private readonly ended = new Map<string, LocalRun>()
  private closed = false
  private readonly onProcessExit = () => {
    for (const run of this.runs.values()) signalGroup(run.pid, 'SIGKILL')
  }

  constructor(
    private readonly store: RunStore,
    private readonly lock: Lock,
    private readonly watchdog: Watchdog,
    private readonly tools: { setpriv: string; prlimit: string | undefined; unshare: string | undefined; mount: string | undefined },
    readonly graceMs: number,
    readonly outputLimitBytes: number,
    readonly startup: ExecutorStartup,
    private readonly procRoot: string,
  ) {
    process.on('exit', this.onProcessExit)
  }

  async probe(): Promise<ExecutorProbe> {
    const hard = hardLimits()
    const noPrlimit = { unavailable: 'prlimit (util-linux) was not found on PATH' }
    return {
      kind: 'local',
      platform: process.platform,
      graceMs: this.graceMs,
      outputLimitBytes: this.outputLimitBytes,
      limits: {
        cpuSeconds: this.tools.prlimit ? { mechanism: 'RLIMIT_CPU', max: hard.cpuSeconds } : noPrlimit,
        memoryBytes: this.tools.prlimit ? { mechanism: 'RLIMIT_AS', max: hard.memoryBytes } : noPrlimit,
      },
    }
  }

  async start(spec: RunSpec): Promise<Run> {
    if (this.closed) throw new ExecutorError('executor_closed', 'the executor is closed')
    if (this.watchdog.unavailable) throw new ExecutorError('executor_unavailable', `orphan protection is down: ${this.watchdog.unavailable}`)
    const argv = validateArgv(spec.argv)
    const limits = validateLimits(spec.limits)
    const outputLimit = spec.outputLimitBytes ?? this.outputLimitBytes
    if (!isCount(outputLimit, 0)) throw new ExecutorError('invalid_limits', `outputLimitBytes must be a non-negative integer, got ${outputLimit}`)
    const protocolLimit = validateStdio(spec)
    const env = buildEnv(spec.env)
    const overlay = spec.overlay && this.overlayOf(spec)
    const cwd = overlay ? overlay.lower : resolveCwd(spec.projectRoot, spec.cwd)
    // On a layer, a program named by a path is found in the chat's view, where the command starts.
    const executable = overlay && argv[0]!.includes('/') ? argv[0]! : resolveExecutable(argv[0]!, cwd, env)

    const launcher = [this.tools.setpriv, '--pdeathsig', 'KILL', '--']
    const requested: RequestedLimits = {}
    if (limits.cpuSeconds !== undefined || limits.memoryBytes !== undefined) {
      if (!this.tools.prlimit) {
        const names = [limits.cpuSeconds !== undefined && 'cpuSeconds', limits.memoryBytes !== undefined && 'memoryBytes'].filter(Boolean).join(', ')
        throw new ExecutorError('limit_unavailable', `${names}: prlimit (util-linux) was not found on PATH`)
      }
      const hard = hardLimits()
      launcher.push(this.tools.prlimit)
      if (limits.cpuSeconds !== undefined) {
        if (hard.cpuSeconds !== null && limits.cpuSeconds + 1 > hard.cpuSeconds) {
          throw new ExecutorError('limit_unavailable', `cpuSeconds=${limits.cpuSeconds} needs a hard RLIMIT_CPU of ${limits.cpuSeconds + 1} s; this server runs under ${hard.cpuSeconds} s`)
        }
        // Soft N sends SIGXCPU at N s; hard N + 1 sends SIGKILL a second later if SIGXCPU is caught or ignored.
        launcher.push(`--cpu=${limits.cpuSeconds}:${limits.cpuSeconds + 1}`)
        requested.cpuSeconds = { soft: limits.cpuSeconds, hard: limits.cpuSeconds + 1 }
      }
      if (limits.memoryBytes !== undefined) {
        const backstop = memoryBackstopBytes(limits.memoryBytes)
        if (hard.memoryBytes !== null && backstop > hard.memoryBytes) {
          throw new ExecutorError(
            'limit_unavailable',
            `memoryBytes=${limits.memoryBytes} needs an RLIMIT_AS backstop of ${backstop} bytes, above the hard RLIMIT_AS of ${hard.memoryBytes} bytes this server runs under`,
          )
        }
        launcher.push(`--as=${backstop}:${backstop}`)
        requested.memoryBytes = { soft: backstop, hard: backstop }
      }
      launcher.push('--', '/bin/sh', '-c', limitGate, 'bangent-limit-gate')
    }

    const gated = Object.keys(requested).length > 0
    const command = [executable, ...argv.slice(1)]
    if (overlay) {
      const { unshare, mount } = this.tools
      launcher.push(...overlayArgv({ unshare: unshare!, mount: mount!, setpriv: this.tools.setpriv }, overlay, overlay.cwd, []))
    }
    const child = spawn(launcher[0]!, [...launcher.slice(1), ...command], {
      cwd,
      env,
      detached: true,
      shell: false,
      stdio: [spec.stdin === 'pipe' ? 'pipe' : 'ignore', 'pipe', 'pipe', ...(gated ? (['pipe', 'pipe'] as const) : [])],
    })
    if (child.pid === undefined) {
      const error = await new Promise<Error>((done) => child.once('error', done))
      throw new ExecutorError('spawn_failed', `${executable}: ${error.message}`, { cause: error })
    }
    this.watchdog.add(child.pid)
    if (gated) {
      try {
        await passLimitGate(child, requested)
      } catch (error) {
        child.stdin?.destroy()
        if (groupMembers(child.pid).length === 0) this.watchdog.remove(child.pid)
        throw error
      }
    }
    let run: LocalRun
    try {
      const memory =
        limits.memoryBytes === undefined
          ? null
          : { limitBytes: limits.memoryBytes, backstopBytes: memoryBackstopBytes(limits.memoryBytes), sampleMs: limits.memorySampleMs ?? defaultMemorySampleMs, procRoot: this.procRoot }
      run = new LocalRun(randomUUID(), child, limits, memory, outputLimit, protocolLimit, spec, this.graceMs, this.store, () => {
        this.watchdog.remove(run.pid)
        this.runs.delete(run.id)
        this.ended.set(run.id, run)
        if (this.ended.size > retainedEndedRuns) this.ended.delete(this.ended.keys().next().value!)
      })
    } catch (error) {
      signalGroup(child.pid, 'SIGKILL')
      throw new ExecutorError('spawn_failed', `the run could not be recorded, so its process group was killed: ${(error as Error).message}`, { cause: error })
    }
    this.runs.set(run.id, run)
    return run
  }

  /** The overlay of a run on a chat's layer, with its `cwd` checked in the chat's view. */
  private overlayOf(spec: RunSpec): { lower: string; upper: string; work: string; cwd: string } {
    const { unshare, mount } = this.tools
    if (!unshare || !mount) throw new ExecutorError('executor_unavailable', 'unshare and mount (util-linux) are required to run a command on a chat\'s layer and were not found on PATH')
    if (typeof spec.projectRoot !== 'string' || !isAbsolute(spec.projectRoot)) throw new ExecutorError('project_root_invalid', `projectRoot must be an absolute path, got ${JSON.stringify(spec.projectRoot)}`)
    let lower: string
    try {
      lower = realpathSync(spec.projectRoot)
    } catch (error) {
      throw new ExecutorError('project_root_invalid', `projectRoot ${spec.projectRoot} is not an existing directory`, { cause: error })
    }
    const { upper, work } = spec.overlay!
    for (const path of [lower, upper, work]) {
      const problem = overlayPathProblem(path)
      if (problem) throw new ExecutorError('project_root_invalid', problem)
    }
    if (typeof spec.cwd !== 'string' || isAbsolute(spec.cwd)) throw new ExecutorError('cwd_outside_project', `cwd ${JSON.stringify(spec.cwd)} must be relative to projectRoot`)
    const parts = spec.cwd.split('/').filter((part) => part !== '' && part !== '.')
    if (parts.includes('..')) throw new ExecutorError('cwd_outside_project', `cwd ${JSON.stringify(spec.cwd)} has a '..' segment`)
    const cwd = parts.join('/')
    const node = lookup({ lower, upper }, cwd)
    if (node.kind === 'absent') throw new ExecutorError('cwd_missing', `cwd ${JSON.stringify(spec.cwd)} does not exist in the chat's view of ${lower}`)
    if (node.kind !== 'dir') throw new ExecutorError('cwd_not_directory', `cwd ${JSON.stringify(spec.cwd)} is not a directory${node.kind === 'symlink' ? ' (a symbolic link, which is not followed)' : ''}`)
    return { lower, upper, work, cwd }
  }

  get(id: string): RunInfo | undefined {
    if (this.closed) throw new ExecutorError('executor_closed', 'the executor is closed')
    return (this.runs.get(id) ?? this.ended.get(id))?.info() ?? this.store.get(id)
  }

  /** Terminates running groups (`SIGTERM`, grace, `SIGKILL`), records them `closed`, then releases the data directory. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await Promise.all([...this.runs.values()].map((run) => run.terminate('close')))
    process.off('exit', this.onProcessExit)
    this.watchdog.close()
    this.store.close()
    this.lock.release()
  }
}

type LeaderExit = { code: number | null; signal: NodeJS.Signals | null }
type MemoryWatch = { limitBytes: number; backstopBytes: number; sampleMs: number; procRoot: string }

class LocalRun implements Run {
  readonly pid: number
  readonly startedAt = Date.now()
  readonly exit: Promise<Exit>
  readonly stdin: Writable | null
  private resolveExit!: (exit: Exit) => void
  private readonly stdout: OutputCapture
  private readonly stderr: OutputCapture
  private readonly protocol: ProtocolReader | null
  private lastActivity = Date.now()
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private termination: Termination | null = null
  private leader: LeaderExit | null = null
  private ended: { at: number; exit: Exit } | null = null
  private readonly timers: ReturnType<typeof setTimeout>[] = []
  private sampleTimer: ReturnType<typeof setTimeout> | undefined
  private readonly memory: MemoryInfo | null

  constructor(
    readonly id: string,
    private readonly child: ChildProcess,
    private readonly limits: Limits,
    private readonly memoryWatch: MemoryWatch | null,
    outputLimit: number,
    protocolLimit: number,
    spec: RunSpec,
    private readonly graceMs: number,
    private readonly store: RunStore,
    private readonly onEnd: () => void,
  ) {
    this.pid = child.pid!
    this.exit = new Promise((done) => (this.resolveExit = done))
    this.stdout = new OutputCapture('stdout', outputLimit, spec.onChunk, spec.onLine)
    this.stderr = new OutputCapture('stderr', outputLimit, spec.onChunk, spec.onLine)
    store.insert(id, this.pid, procStat(this.pid)?.startTicks ?? null, this.startedAt)
    this.protocol = spec.protocol ? new ProtocolReader(spec.protocol.stream, protocolLimit, spec.protocol.onMessage, spec.protocol.onError) : null
    this.stdin = child.stdin ?? null
    // A write after the process closed its stdin fails with EPIPE; the writer sees it in its callback, the server must not crash.
    this.stdin?.on('error', () => {})
    for (const stream of ['stdout', 'stderr'] as const) {
      const display = stream === 'stdout' ? this.stdout : this.stderr
      const protocol = this.protocol && spec.protocol!.stream === stream ? this.protocol : null
      child[stream]!.on('data', (data: Buffer) => {
        if (!protocol) {
          this.lastActivity = Date.now()
          display.push(data)
        } else if (protocol.push(data) > 0) this.lastActivity = Date.now()
      })
    }
    child.on('exit', (code, signal) => this.onLeaderExit({ code, signal }))
    child.on('close', () => this.finish())
    if (limits.timeoutMs > 0) this.timers.push(setTimeout(() => void this.terminate('timeout'), limits.timeoutMs))
    if (limits.idleTimeoutMs) this.watchIdle(limits.idleTimeoutMs)
    this.memory = memoryWatch && { limitBytes: memoryWatch.limitBytes, backstopBytes: memoryWatch.backstopBytes, sampleMs: memoryWatch.sampleMs, samples: 0, peakRssBytes: 0 }
    if (memoryWatch) this.scheduleSample(memoryWatch.sampleMs)
  }

  /** One timer per run, unref'd so it never keeps the server alive, and stopped once the leader exits or the run is terminating. */
  private scheduleSample(ms: number): void {
    this.sampleTimer = setTimeout(() => this.sampleMemory(), ms)
    this.sampleTimer.unref()
  }

  private sampleMemory(confirmingVanish = false): void {
    const watch = this.memoryWatch!
    const memory = this.memory!
    if (this.leader || this.termination || this.ended) return
    const sample = groupRss(this.pid, watch.procRoot)
    if (!sample.ok) return this.unenforceable(`the memory sampler failed: ${sample.error}`)
    if (sample.members === 0) {
      // The leader may have exited and not been reaped yet; its exit, if any, arrives within the grace and wins.
      if (confirmingVanish) return this.unenforceable(`process group ${this.pid} has no live member under ${watch.procRoot}, but its leader has not exited`)
      this.sampleTimer = setTimeout(() => this.sampleMemory(true), reapGraceMs)
      this.sampleTimer.unref()
      return
    }
    memory.samples++
    memory.peakRssBytes = Math.max(memory.peakRssBytes, sample.bytes)
    if (sample.bytes > watch.limitBytes) {
      void this.terminate('memory-limit', { memory: { limitBytes: watch.limitBytes, rssBytes: sample.bytes, members: sample.members } })
      return
    }
    this.scheduleSample(watch.sampleMs)
  }

  private unenforceable(error: string): void {
    void this.terminate('limit-unavailable', { error: `memoryBytes=${this.memoryWatch!.limitBytes}: ${error}` })
  }

  private watchIdle(ms: number): void {
    const wait = this.lastActivity + ms - Date.now()
    if (wait <= 0) void this.terminate('idle-timeout')
    else this.idleTimer = setTimeout(() => this.watchIdle(ms), wait)
  }

  cancel(): Promise<Exit> {
    return this.terminate('cancel')
  }

  /** The one path for timeout, cancel and close. Only the first call acts; a run whose leader has exited is left alone. */
  terminate(reason: TerminationReason, detail: Pick<Termination, 'memory' | 'error'> = {}): Promise<Exit> {
    if (this.termination || this.leader || this.ended) return this.exit
    clearTimeout(this.idleTimer)
    clearTimeout(this.sampleTimer)
    this.termination = { reason, sigtermAt: Date.now(), sigkillAt: null, ...detail }
    this.store.setTermination(this.id, this.termination)
    signalGroup(this.pid, 'SIGTERM')
    this.timers.push(setTimeout(() => this.kill(), this.graceMs))
    return this.exit
  }

  info(): RunInfo {
    return {
      id: this.id,
      status: this.ended ? 'ended' : 'running',
      pid: this.pid,
      startedAt: this.startedAt,
      endedAt: this.ended?.at ?? null,
      exit: this.ended?.exit ?? null,
      termination: this.termination ? { ...this.termination } : null,
      stdout: this.stdout.info(),
      stderr: this.stderr.info(),
      protocol: this.protocol?.info() ?? null,
      memory: this.memory ? { ...this.memory } : null,
    }
  }

  private kill(): void {
    if (this.ended || !signalGroup(this.pid, 0)) return
    if (this.termination && this.termination.sigkillAt === null) {
      this.termination.sigkillAt = Date.now()
      this.store.setTermination(this.id, this.termination)
    }
    signalGroup(this.pid, 'SIGKILL')
  }

  private onLeaderExit(leader: LeaderExit): void {
    this.leader = leader
    clearTimeout(this.idleTimer)
    clearTimeout(this.sampleTimer)
    // No process of the run outlives its leader: leftovers are killed now, or at the end of the grace period if terminating.
    if (!this.termination) this.kill()
    // A process that left the group can hold the pipes open; stop waiting for them after the grace period.
    this.timers.push(
      setTimeout(() => {
        this.kill()
        this.child.stdout!.destroy()
        this.child.stderr!.destroy()
        this.finish()
      }, this.graceMs + 1000),
    )
  }

  private finish(): void {
    if (this.ended || !this.leader) return
    for (const timer of this.timers) clearTimeout(timer)
    clearTimeout(this.idleTimer)
    clearTimeout(this.sampleTimer)
    this.stdin?.destroy()
    this.stdout.end()
    this.stderr.end()
    this.protocol?.end()
    const { code, signal } = this.leader
    let exit: Exit
    const reason = this.termination?.reason
    if (reason === 'memory-limit') {
      exit = { kind: 'limit', limit: 'memoryBytes', signal }
    } else if (reason === 'limit-unavailable') {
      exit = { kind: 'limit-unavailable', limit: 'memoryBytes', reason: this.termination!.error!, code, signal }
    } else if (reason) {
      const kinds = { timeout: 'timeout', 'idle-timeout': 'timeout', cancel: 'cancelled', close: 'closed' } as const
      exit = { kind: kinds[reason], code, signal }
    } else if (signal === 'SIGXCPU' && this.limits.cpuSeconds !== undefined) {
      exit = { kind: 'limit', limit: 'cpuSeconds', signal }
    } else if (signal) {
      exit = { kind: 'signaled', signal }
    } else {
      exit = { kind: 'exited', code: code ?? 0 }
    }
    this.ended = { at: Date.now(), exit }
    this.store.finish(this.id, this.ended.at, exit, this.info())
    this.onEnd()
    this.resolveExit(exit)
  }
}
