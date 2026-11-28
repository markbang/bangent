import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Writable } from 'node:stream'
import type { PiEvent } from '../chat/types'
import type { Exit } from '../executor'
import type { Runtime, RuntimeRun, ToolBridge } from '../runtime'
import type { SessionId, WorkspaceId } from '../workspace'
import { approvalIdOf, commandLine } from './approval-prompt'
import { PiRpc, PiRpcError } from './rpc'

export const piVersion = '1.6.1'

/**
 * The model provider Pi talks to: extensions that register it, its name and model, and the variables those extensions read.
 * Nothing a caller does not pass reaches Pi. `server/local/` builds the real Anthropic provider; tests pass the local fake one.
 */
export interface PiProvider {
  extensions: string[]
  provider: string
  model: string
  env?: Record<string, string>
  /** Turns off Pi's automatic network activity (`--offline`, `PI_OFFLINE`); default true. A remote model provider sets false. */
  offline?: boolean
}

export interface PiHostStart {
  runtime: Runtime
  workspace: WorkspaceId
  projectRoot: string
  holder: SessionId
  /** The account the workspace belongs to, recorded on its workspace row. */
  owner?: string
  /** Pi's private state: `home/` (its HOME), `sessions/` (`--session-dir`) and `tmp/`. Keep it under the server's data directory. */
  stateDir: string
  provider: PiProvider
  /** Reopen this Pi session; without it Pi creates one and `get_state` names it. */
  sessionId?: string
}

export interface PiHost {
  readonly run: RuntimeRun
  readonly rpc: PiRpc
  /**
   * The user's answer to a bridge approval Pi asked about (an `extension_ui_request` carrying `approval`): recorded in the
   * run's tool bridge, then sent to Pi as the dialog's `extension_ui_response`. One answer per request; false if the request
   * is not an open approval of this host, and then Pi is told nothing.
   */
  respond(requestId: string, confirmed: boolean): boolean
  /** Ends Pi's stdin, which Pi treats as orderly shutdown; cancels the run if it has not exited within `timeoutMs`. */
  close(options?: { timeoutMs?: number }): Promise<Exit>
  /** Terminates the run's process group. */
  cancel(): Promise<Exit>
}

/** The pinned Pi CLI bundle, run with Node (`docs/spikes/pi-rpc.md` §5). */
export function resolvePiCli(): string {
  let entry: string
  try {
    entry = Bun.resolveSync('@earendil-works/pi-coding-agent', import.meta.dir)
  } catch (error) {
    throw new Error(`@earendil-works/pi-coding-agent@${piVersion} is not installed; run \`bun install --frozen-lockfile\``, { cause: error })
  }
  const root = resolve(dirname(entry), '..')
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  if (version !== piVersion) throw new Error(`installed Pi is ${version} at ${root}; the host is pinned to ${piVersion}`)
  const cli = join(root, 'dist/bundle/cli.js')
  if (!existsSync(cli)) throw new Error(`Pi ${piVersion} at ${root} has no ${cli}; reinstall it`)
  return cli
}

function resolveNode(): string {
  const node = Bun.which('node')
  if (!node) throw new Error('node is not on PATH; the Pi host runs Pi with Node')
  return node
}

/**
 * Pi's environment, built from an allowlist: every inherited variable is removed, so no provider key or login of the
 * server's user reaches it. HOME is private; network startup work is off unless the provider is remote.
 */
export function piEnv(stateDir: string, provider: PiProvider): Record<string, string | null> {
  return {
    ...Object.fromEntries(Object.keys(process.env).map((key) => [key, null])),
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: join(stateDir, 'home'),
    TMPDIR: join(stateDir, 'tmp'),
    LANG: 'C.UTF-8',
    ...(provider.offline !== false && { PI_OFFLINE: '1' }),
    PI_SKIP_VERSION_CHECK: '1',
    PI_TELEMETRY: '0',
    ...provider.env,
  }
}

/** The extension that gives Pi its only tools, `bash`, `read`, `write` and `edit`, each a request to the run's tool bridge. */
export const bridgeExtension = join(import.meta.dir, 'bridge-extension.ts')

const dialogMethods = new Set(['select', 'confirm', 'input', 'editor'])

/**
 * Pi's tools are the bridge extension's alone: built-ins are off, and so is discovery of extensions, skills, prompts, themes,
 * MCP and project-local resources. The provider's extensions register a provider, not tools.
 */
export function piArgv(cli: string, stateDir: string, provider: PiProvider, sessionId?: string): string[] {
  return [
    resolveNode(),
    cli,
    '--mode',
    'rpc',
    '--no-builtin-tools',
    '--no-extensions',
    '--no-skills',
    '--no-prompt-templates',
    '--no-themes',
    '--no-mcp',
    '--no-approve',
    ...(provider.offline === false ? [] : ['--offline']),
    '--session-dir',
    join(stateDir, 'sessions'),
    ...(sessionId === undefined ? [] : ['--session-id', sessionId]),
    '-e',
    bridgeExtension,
    ...provider.extensions.flatMap((path) => ['-e', path]),
    '--provider',
    provider.provider,
    '--model',
    provider.model,
  ]
}

/** Starts `node <pi cli> --mode rpc` as the workspace's agent-host run: stdin piped, stdout read as Pi's protocol, no wall-clock limit. */
export async function startPiHost(start: PiHostStart): Promise<PiHost> {
  const stateDir = resolve(start.stateDir)
  for (const dir of ['home', 'sessions', 'tmp']) mkdirSync(join(stateDir, dir), { recursive: true, mode: 0o700 })
  const argv = piArgv(resolvePiCli(), stateDir, start.provider, start.sessionId)
  let stdin: Writable | null = null
  let bridge: ToolBridge | null = null
  /** Open approval dialogs: Pi's request id to the bridge's approval id. */
  const open = new Map<string, string>()
  const onEvent = (event: PiEvent): PiEvent => {
    if (event.type !== 'extension_ui_request' || !dialogMethods.has(event.method)) return event
    const approvalId = event.method === 'confirm' ? approvalIdOf(event.message) : undefined
    const pending = approvalId === undefined ? undefined : bridge?.pending().find((p) => p.approvalId === approvalId && p.decision === null)
    if (!pending || [...open.values()].includes(pending.approvalId)) {
      // Only the bridge's own approvals reach the user; any other dialog is dismissed so Pi does not wait on it.
      rpc.send({ type: 'extension_ui_response', id: event.id, cancelled: true })
      return event
    }
    open.set(event.id, pending.approvalId)
    const { argv, cwd, reason } = pending
    return { ...event, approval: { approvalId: pending.approvalId, argv, cwd, ...(reason !== undefined && { reason }), command: commandLine(argv, cwd) } }
  }
  const rpc = new PiRpc(
    (line) => {
      if (!stdin?.writable) throw new Error("Pi's stdin is not open")
      stdin.write(line)
    },
    { onEvent },
  )
  const run = await start.runtime.start({
    workspace: start.workspace,
    projectRoot: start.projectRoot,
    holder: start.holder,
    ...(start.owner !== undefined && { owner: start.owner }),
    mode: 'agent-host',
    spec: {
      argv,
      cwd: '',
      env: piEnv(stateDir, start.provider),
      stdin: 'pipe',
      limits: { timeoutMs: 0 },
      protocol: {
        stream: 'stdout',
        onMessage: (message) => rpc.receive(message),
        onError: (error) => rpc.close(new PiRpcError('protocol', `Pi's protocol stream failed: ${error}`)),
      },
    },
  })
  stdin = run.stdin
  bridge = run.bridge
  void run.exit.then(
    (exit) => rpc.close(new PiRpcError('closed', `the Pi host run ${run.id} ended (${exit.kind})`)),
    (error) => rpc.close(new PiRpcError('closed', `the Pi host run ${run.id} failed: ${error}`)),
  )
  return {
    run,
    rpc,
    respond(requestId, confirmed) {
      const approvalId = open.get(requestId)
      if (approvalId === undefined) return false
      open.delete(requestId)
      const recorded = bridge?.decide(approvalId, confirmed ? 'allow' : 'deny') ?? false
      rpc.send({ type: 'extension_ui_response', id: requestId, confirmed: confirmed && recorded })
      return recorded
    },
    async close({ timeoutMs = 10_000 } = {}) {
      run.stdin?.end()
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), timeoutMs)))
      const exited = await Promise.race([run.exit, late])
      clearTimeout(timer)
      return exited === 'late' ? run.cancel() : exited
    },
    cancel: () => run.cancel(),
  }
}
