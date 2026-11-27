import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createFakePiProvider } from '../chat/fake-pi'
import { type SandboxProvider, SandboxRunError } from '../chat/types'
import { createSessionPiProvider, type PiProvider, PiSessionStore, resolvePiCli, type SessionPiProvider } from '../pi'
import { askApproval, type BridgeAuditEntry, type LocalRuntime, maxSocketPath, openRuntime } from '../runtime'

export type ProviderName = 'fake' | 'pi'
export type WorkspaceRootSource = 'env' | 'default'

/** What `GET /api/config` answers. Never a key. */
export type ServerConfig = {
  provider: ProviderName
  requestedProvider: ProviderName
  /** Why Pi cannot run: it did not start, or its last run failed. Absent while all is well. */
  error?: string
  /** Where Pi's Anthropic credential comes from, never its value; absent for `fake` and when none is configured. */
  credential?: CredentialSource
  workspaceRoot: string
  workspaceRootSource: WorkspaceRootSource
}

type Env = Record<string, string | undefined>

export const defaultPiModel = 'claude-sonnet-4-5'
const modelPattern = /^[A-Za-z0-9._:-]{1,64}$/

/** `BANGENT_PROVIDER=fake|pi`, default `fake`; `BANGENT_PI=1` is an alias for `pi`. Anything else throws. */
export function requestedProvider(env: Env): ProviderName {
  const raw = env.BANGENT_PROVIDER ?? ''
  const alias = env.BANGENT_PI ?? ''
  if (alias !== '' && alias !== '0' && alias !== '1') throw new Error(`BANGENT_PI must be "1" or "0", got ${JSON.stringify(alias)}.`)
  if (raw !== '' && raw !== 'fake' && raw !== 'pi') throw new Error(`BANGENT_PROVIDER must be "fake" or "pi", got ${JSON.stringify(raw)}.`)
  if (raw === 'fake' && alias === '1') throw new Error('BANGENT_PROVIDER=fake contradicts BANGENT_PI=1; unset one of them.')
  if (raw !== '') return raw
  return alias === '1' ? 'pi' : 'fake'
}

export type Platform = { platform: NodeJS.Platform; home: string; env: Env }

/** The user's data directory, outside any project: `~/.local/share`, `~/Library/Application Support` or `%LOCALAPPDATA%`, then `bangent/workspaces`. */
export function defaultWorkspaceRoot({ platform, home, env }: Platform): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'bangent', 'workspaces')
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'bangent', 'workspaces')
  return join(home, '.local', 'share', 'bangent', 'workspaces')
}

/** The Git repository holding `dir`: the nearest of it and its ancestors with a `.git` directory or worktree file. */
export function repositoryOf(dir: string): string | undefined {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return at
    if (dirname(at) === at) return undefined
  }
}

/** `path` with its longest existing prefix resolved through symbolic links. */
function canonical(path: string): string {
  const missing: string[] = []
  let at = resolve(path)
  while (!existsSync(at) && dirname(at) !== at) {
    missing.unshift(basename(at))
    at = dirname(at)
  }
  return join(realpathSync(at), ...missing)
}

const inside = (child: string, parent: string) => {
  const path = relative(parent, child)
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path))
}

/**
 * `BANGENT_WORKSPACE_ROOT` (absolute), else the platform default. A root inside the Git repository that holds the server's
 * working directory is refused: workspaces never nest in the product's repository, and Pi there would read its `AGENTS.md`.
 */
export function workspaceRoot(env: Env, cwd: string, { platform = process.platform, home = homedir() }: { platform?: NodeJS.Platform; home?: string } = {}): { root: string; source: WorkspaceRootSource } {
  const raw = env.BANGENT_WORKSPACE_ROOT ?? ''
  if (raw !== '' && !isAbsolute(raw)) throw new Error(`BANGENT_WORKSPACE_ROOT must be an absolute path, got ${JSON.stringify(raw)}.`)
  const root = raw === '' ? resolve(defaultWorkspaceRoot({ platform, home, env })) : resolve(raw)
  const source: WorkspaceRootSource = raw === '' ? 'default' : 'env'
  const repository = repositoryOf(cwd)
  if (repository !== undefined && inside(canonical(root), canonical(repository))) {
    throw new Error(
      `The workspace root ${root} (${source === 'env' ? 'BANGENT_WORKSPACE_ROOT' : 'default'}) is inside the Git repository ${repository}, which holds the server's working directory. ` +
        'Set BANGENT_WORKSPACE_ROOT to an absolute path outside it.',
    )
  }
  return { root, source }
}

export type CredentialSource = 'ANTHROPIC_API_KEY' | 'ANTHROPIC_OAUTH_TOKEN' | 'ANTHROPIC_AUTH_TOKEN' | 'BANGENT_PI_AGENT_DIR'

/** Environment credentials Pi's Anthropic provider reads, in the order the server picks them. */
export const credentialVariables = ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN'] as const

export const noCredential =
  'no Anthropic credential is configured: set ANTHROPIC_API_KEY, ANTHROPIC_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_AUTH_TOKEN, or set BANGENT_PI_AGENT_DIR to a Pi agent directory with a login (`pi auth login anthropic`)'

/** Why `BANGENT_PI_AGENT_DIR` cannot be used; only existence is checked, its credentials are never read. */
function agentDirProblem(dir: string): string | undefined {
  if (!isAbsolute(dir)) return `BANGENT_PI_AGENT_DIR must be an absolute path, got ${JSON.stringify(dir)}`
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return `BANGENT_PI_AGENT_DIR ${dir} is not a directory; run \`pi auth login anthropic\` or point it at your Pi agent directory (default ~/.pi/agent)`
  if (!existsSync(join(dir, 'auth.json'))) return `BANGENT_PI_AGENT_DIR ${dir} has no auth.json; run \`pi auth login anthropic\` first`
  return undefined
}

/**
 * Pi's built-in Anthropic provider, model `BANGENT_PI_MODEL` (default `claude-sonnet-4-5`), with exactly one credential source:
 * the first of `ANTHROPIC_API_KEY`, `ANTHROPIC_OAUTH_TOKEN`, `ANTHROPIC_AUTH_TOKEN`, else an existing Pi login through
 * `BANGENT_PI_AGENT_DIR` (passed as `PI_CODING_AGENT_DIR`). `missing` marks the case where nothing is configured at all.
 */
export function anthropicProvider(env: Env): { provider: PiProvider; credential: CredentialSource } | { error: string; missing?: true } {
  const model = env.BANGENT_PI_MODEL || defaultPiModel
  if (!modelPattern.test(model)) return { error: `BANGENT_PI_MODEL must match ${modelPattern.source}, got ${JSON.stringify(model)}` }
  const agentDir = env.BANGENT_PI_AGENT_DIR ?? ''
  const agentProblem = agentDir === '' ? undefined : agentDirProblem(agentDir)
  if (agentProblem !== undefined) return { error: agentProblem }
  const base = { extensions: [], provider: 'anthropic', model, offline: false }
  for (const name of credentialVariables) {
    const value = env[name] ?? ''
    if (value !== '') return { provider: { ...base, env: { [name]: value } }, credential: name }
  }
  if (agentDir !== '') return { provider: { ...base, env: { PI_CODING_AGENT_DIR: resolve(agentDir) } }, credential: 'BANGENT_PI_AGENT_DIR' }
  return { error: noCredential, missing: true }
}

export interface LocalProviderStart {
  env?: Env
  cwd?: string
  /** The server's data directory: Pi's runtime goes to `<dataDir>/rt`, its private state to `<dataDir>/pi`. */
  dataDir: string
  /** The server's SQLite file; Pi session ids are kept there by chat session. */
  databasePath: string
  /** Replaces the Anthropic provider when `pi` is selected; tests pass the local fake model. */
  pi?: PiProvider
  /** For the default workspace root; default the running platform and the user's home. */
  platform?: NodeJS.Platform
  home?: string
  fakeDelayMs?: number
  onAudit?: (entry: BridgeAuditEntry) => void
  log?: (line: string) => void
}

export interface LocalProvider {
  provider: SandboxProvider
  config: ServerConfig
  /** The runtime Pi runs under and the per-session Pi provider, when Pi is active. */
  runtime?: LocalRuntime
  pi?: SessionPiProvider
  close(): Promise<void>
}

function piStartProblem(runtimeDir: string): string | undefined {
  try {
    resolvePiCli()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  if (!Bun.which('node')) return 'node is not on PATH; Pi runs with Node'
  const socket = join(resolve(runtimeDir), 'bridge', `${crypto.randomUUID()}.sock`)
  if (Buffer.byteLength(socket) > maxSocketPath) {
    return `tool socket paths under ${runtimeDir} are longer than ${maxSocketPath} bytes; set BANGENT_DB to a shorter path`
  }
  return undefined
}

function describe(config: ServerConfig, model: string | undefined): string {
  const active =
    config.provider === 'fake'
      ? 'fake'
      : config.error === undefined
        ? `pi (model ${model}${config.credential === undefined ? '' : `, credential from ${config.credential}`})`
        : `pi is unavailable: ${config.error}; chat requests answer with this error`
  return `bangent provider: ${active} (requested=${config.requestedProvider}, effective=${config.provider}); workspaces in ${config.workspaceRoot} (${config.workspaceRootSource})`
}

/** An explicit `pi` is never served by another provider; there is no fallback. */
function assertEffective(config: ServerConfig, effective: ProviderName): void {
  if (config.requestedProvider !== effective || config.provider !== effective) {
    throw new Error(`provider invariant broken: requested=${config.requestedProvider}, config=${config.provider}, effective=${effective}; an explicit pi must never fall back`)
  }
}

/** A Pi that could not start: every run fails with the reason, and nothing else answers. */
function unavailable(config: ServerConfig): SandboxProvider {
  return {
    async *run() {
      throw new SandboxRunError(`Pi is unavailable: ${config.error}`)
    },
  }
}

/** Picks the chat provider from the environment and logs one line naming it. A `pi` request that cannot run stays `pi` and reports why; it never becomes `fake`. */
export async function startLocalProvider({ env = process.env, cwd = process.cwd(), dataDir, databasePath, pi, platform, home, fakeDelayMs, onAudit, log = console.log }: LocalProviderStart): Promise<LocalProvider> {
  const requested = requestedProvider(env)
  const workspaces = workspaceRoot(env, cwd, { ...(platform && { platform }), ...(home !== undefined && { home }) })
  const config: ServerConfig = { provider: requested, requestedProvider: requested, workspaceRoot: workspaces.root, workspaceRootSource: workspaces.source }
  if (requested === 'fake') {
    assertEffective(config, 'fake')
    log(describe(config, undefined))
    return { provider: createFakePiProvider({ delayMs: fakeDelayMs }), config, close: async () => {} }
  }
  const failed = (error: string): LocalProvider => {
    config.error = error
    assertEffective(config, 'pi')
    log(describe(config, undefined))
    return { provider: unavailable(config), config, close: async () => {} }
  }

  const chosen = pi ? { provider: pi } : anthropicProvider(env)
  if ('error' in chosen) return failed(chosen.error)
  if ('credential' in chosen) config.credential = chosen.credential
  const runtimeDir = join(dataDir, 'rt')
  const problem = piStartProblem(runtimeDir)
  if (problem !== undefined) return failed(problem)
  let runtime: LocalRuntime
  try {
    runtime = await openRuntime({ dataDir: runtimeDir, bridge: { approval: askApproval, ...(onAudit && { onAudit }) } })
  } catch (error) {
    return failed(`the runtime at ${runtimeDir} did not open: ${error instanceof Error ? error.message : String(error)}`)
  }
  const sessions = new PiSessionStore({ path: databasePath })
  const provider = createSessionPiProvider({
    runtime,
    sessions,
    workspaceRoot: workspaces.root,
    stateRoot: join(dataDir, 'pi'),
    provider: chosen.provider,
    onOutcome: (error) => {
      if (error === undefined) delete config.error
      else config.error = error
    },
  })
  assertEffective(config, 'pi')
  log(describe(config, chosen.provider.model))
  return {
    provider,
    config,
    runtime,
    pi: provider,
    async close() {
      await provider.close()
      await runtime.close()
      sessions.close()
    },
  }
}
