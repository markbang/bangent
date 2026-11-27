import { isAbsolute, join, resolve } from 'node:path'
import { createFakePiProvider } from '../chat/fake-pi'
import type { SandboxProvider } from '../chat/types'
import { createSessionPiProvider, type PiProvider, PiSessionStore, resolvePiCli, type SessionPiProvider } from '../pi'
import { askApproval, type BridgeAuditEntry, type LocalRuntime, maxSocketPath, openRuntime } from '../runtime'

export type ProviderName = 'fake' | 'pi'
export type WorkspaceRootSource = 'env' | 'default'

/** What `GET /api/config` answers. Never a key. */
export type ServerConfig = {
  provider: ProviderName
  requestedProvider: ProviderName
  /** Why `pi` was requested but `fake` runs. */
  fallback?: string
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

/** `BANGENT_WORKSPACE_ROOT` (absolute), else `<cwd>/.data/workspaces`. */
export function workspaceRoot(env: Env, cwd: string): { root: string; source: WorkspaceRootSource } {
  const raw = env.BANGENT_WORKSPACE_ROOT ?? ''
  if (raw === '') return { root: join(resolve(cwd), '.data', 'workspaces'), source: 'default' }
  if (!isAbsolute(raw)) throw new Error(`BANGENT_WORKSPACE_ROOT must be an absolute path, got ${JSON.stringify(raw)}.`)
  return { root: resolve(raw), source: 'env' }
}

/** Pi's built-in Anthropic provider with `ANTHROPIC_API_KEY`, or why it cannot be used. Model: `BANGENT_PI_MODEL`, default `claude-sonnet-4-5`. */
export function anthropicProvider(env: Env): { provider: PiProvider } | { fallback: string } {
  const model = env.BANGENT_PI_MODEL || defaultPiModel
  if (!modelPattern.test(model)) throw new Error(`BANGENT_PI_MODEL must match ${modelPattern.source}, got ${JSON.stringify(model)}.`)
  const key = env.ANTHROPIC_API_KEY ?? ''
  if (key === '') return { fallback: 'ANTHROPIC_API_KEY is not set' }
  return { provider: { extensions: [], provider: 'anthropic', model, env: { ANTHROPIC_API_KEY: key }, offline: false } }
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
    return `tool socket paths under ${runtimeDir} are longer than ${maxSocketPath} bytes; start the server from a shorter directory or set BANGENT_DB to a shorter path`
  }
  return undefined
}

function describe(config: ServerConfig, model: string | undefined): string {
  const active = config.provider === 'pi' ? `pi (model ${model})` : 'fake'
  const fallback = config.fallback === undefined ? '' : `; pi was requested but ${config.fallback}, so the fake provider runs`
  return `bangent provider: ${active}${fallback}; workspaces in ${config.workspaceRoot} (${config.workspaceRootSource})`
}

/** Picks the chat provider from the environment and logs one line naming it; a `pi` request that cannot run falls back to `fake` and says why. */
export async function startLocalProvider({ env = process.env, cwd = process.cwd(), dataDir, databasePath, pi, fakeDelayMs, onAudit, log = console.log }: LocalProviderStart): Promise<LocalProvider> {
  const requested = requestedProvider(env)
  const workspaces = workspaceRoot(env, cwd)
  const base = { requestedProvider: requested, workspaceRoot: workspaces.root, workspaceRootSource: workspaces.source }
  const fake = (fallback?: string): LocalProvider => {
    const config: ServerConfig = { provider: 'fake', ...base, ...(fallback !== undefined && { fallback }) }
    log(describe(config, undefined))
    return { provider: createFakePiProvider({ delayMs: fakeDelayMs }), config, close: async () => {} }
  }
  if (requested === 'fake') return fake()

  const chosen = pi ? { provider: pi } : anthropicProvider(env)
  if ('fallback' in chosen) return fake(chosen.fallback)
  const runtimeDir = join(dataDir, 'rt')
  const problem = piStartProblem(runtimeDir)
  if (problem !== undefined) return fake(`Pi cannot start: ${problem}`)
  let runtime: LocalRuntime
  try {
    runtime = await openRuntime({ dataDir: runtimeDir, bridge: { approval: askApproval, ...(onAudit && { onAudit }) } })
  } catch (error) {
    return fake(`Pi cannot start: the runtime at ${runtimeDir} did not open: ${error instanceof Error ? error.message : String(error)}`)
  }
  const sessions = new PiSessionStore({ path: databasePath })
  const provider = createSessionPiProvider({ runtime, sessions, workspaceRoot: workspaces.root, stateRoot: join(dataDir, 'pi'), provider: chosen.provider })
  const config: ServerConfig = { provider: 'pi', ...base }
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
