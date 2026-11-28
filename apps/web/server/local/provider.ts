import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createFakePiProvider } from '../chat/fake-pi'
import { type ApprovalAnswer, type SandboxProvider, SandboxRunError } from '../chat/types'
import { createSessionPiProvider, type PiProvider, PiSessionStore, resolvePiCli, type SessionPiProvider } from '../pi'
import { askApproval, type BridgeAuditEntry, type LocalRuntime, maxSocketPath, openRuntime } from '../runtime'
import { type AuthFormId, catalogue, catalogueEntry, fakeProviderId } from '../settings/catalogue'
import { nextSettings, withoutCredential } from '../settings/input'
import { type Settings, type SettingsSource, SettingsStore } from '../settings/store'

export type ProviderName = 'fake' | 'pi'
export type WorkspaceRootSource = 'env' | 'default'

/** What `GET /api/config` answers. Never a key. */
export type ServerConfig = {
  provider: ProviderName
  requestedProvider: ProviderName
  /** Why Pi cannot run: it did not start, or its last run failed. Absent while all is well. */
  error?: string
  /** The environment variable an active Pi's credential comes from, never its value; absent for `fake`, for settings and when none is configured. */
  credential?: CredentialSource
  /** Whether the credential was saved in settings or comes from the environment; absent for `fake` and when none is configured. */
  credentialSource?: CredentialOrigin
  /** False only when the selected provider has no credential at all: the server needs setup. True for `fake`, and for a credential with an unusable setting. */
  configured: boolean
  /** Pi's provider id and model, when Pi is selected. */
  piProvider?: string
  model?: string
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

/** Where an active Pi's credential comes from: the environment variable (or `BANGENT_PI_AGENT_DIR`) that holds it. */
export type CredentialSource = string

export type CredentialOrigin = 'settings' | 'environment'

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

type Chosen = { provider: PiProvider; credential: CredentialSource } | { error: string; missing?: true }

function anthropicFromEnv(env: Env, model: string): Chosen {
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

/**
 * Pi's built-in Anthropic provider, model `BANGENT_PI_MODEL` (default `claude-sonnet-4-5`), with exactly one credential source:
 * the first of `ANTHROPIC_API_KEY`, `ANTHROPIC_OAUTH_TOKEN`, `ANTHROPIC_AUTH_TOKEN`, else an existing Pi login through
 * `BANGENT_PI_AGENT_DIR` (passed as `PI_CODING_AGENT_DIR`). `missing` marks the case where nothing is configured at all.
 */
export function anthropicProvider(env: Env): Chosen {
  const model = env.BANGENT_PI_MODEL || defaultPiModel
  if (!modelPattern.test(model)) return { error: `BANGENT_PI_MODEL must match ${modelPattern.source}, got ${JSON.stringify(model)}` }
  return anthropicFromEnv(env, model)
}

/** The chat provider the settings file, else the environment, selects. A Pi selection without `provider` carries `error`. */
export type Selection =
  | { kind: 'fake' }
  | {
      kind: 'pi'
      id: string
      model: string
      auth: AuthFormId | null
      source: CredentialOrigin | 'none'
      credential?: CredentialSource
      provider?: PiProvider
      error?: string
      /** No credential for the selected provider anywhere. */
      missing?: true
    }

const authOfVariable = (variable: string): AuthFormId | null =>
  catalogue.flatMap((entry) => entry.auth).find((form) => form.variable === variable)?.id ?? null

/**
 * Settings win: their provider and model, their credential for that provider, else the provider's environment credential.
 * Without settings, `BANGENT_PROVIDER` and the Anthropic environment decide, as before. A selected Pi with no credential is
 * an error, never the fake provider.
 */
export function selectProvider(env: Env, settings: Settings | undefined): Selection {
  if (settings === undefined) {
    if (requestedProvider(env) === 'fake') return { kind: 'fake' }
    const model = env.BANGENT_PI_MODEL || defaultPiModel
    const chosen = anthropicProvider(env)
    if ('error' in chosen) return { kind: 'pi', id: 'anthropic', model, auth: null, source: 'none', error: chosen.error, ...(chosen.missing && { missing: true as const }) }
    return { kind: 'pi', id: 'anthropic', model, auth: authOfVariable(chosen.credential), source: 'environment', credential: chosen.credential, provider: chosen.provider }
  }
  if (settings.provider === fakeProviderId) return { kind: 'fake' }
  const entry = catalogueEntry(settings.provider)
  const unusable = (id: string, model: string, error: string): Selection => ({ kind: 'pi', id, model, auth: null, source: 'none', error })
  if (!entry) return unusable(settings.provider, settings.model ?? '', `the saved provider "${settings.provider}" is not offered; choose one in Settings`)
  const model = settings.model ?? (entry.models[0] as string)
  if (!entry.models.includes(model)) return unusable(entry.id, model, `the saved model "${model}" is not offered for ${entry.label}; choose one in Settings`)
  const base = { extensions: [], provider: entry.id, model, offline: false }
  const stored = settings.credentials[entry.id]
  const form = stored && entry.auth.find((candidate) => candidate.id === stored.auth)
  if (stored && form) return { kind: 'pi', id: entry.id, model, auth: form.id, source: 'settings', provider: { ...base, env: { [form.variable]: stored.value } } }
  if (entry.id === 'anthropic') {
    const chosen = anthropicFromEnv(env, model)
    if (!('error' in chosen)) return { kind: 'pi', id: entry.id, model, auth: authOfVariable(chosen.credential), source: 'environment', credential: chosen.credential, provider: chosen.provider }
    if (!chosen.missing) return unusable(entry.id, model, chosen.error)
  } else {
    for (const candidate of entry.auth) {
      const value = env[candidate.variable] ?? ''
      if (value !== '') return { kind: 'pi', id: entry.id, model, auth: candidate.id, source: 'environment', credential: candidate.variable, provider: { ...base, env: { [candidate.variable]: value } } }
    }
  }
  const variables = entry.id === 'anthropic' ? 'ANTHROPIC_API_KEY or ANTHROPIC_OAUTH_TOKEN' : entry.auth.map((candidate) => candidate.variable).join(' or ')
  return { ...unusable(entry.id, model, `no ${entry.label} credential is configured: paste one in Settings or set ${variables}`), missing: true } as Selection
}

/** `GET /api/providers`: what the settings page offers. */
export type ProviderInfo = { id: string; label: string; auth: { id: AuthFormId; label: string }[]; models: string[] }

/** `GET /api/settings`. Never a credential, nor anything derived from one. */
export type SettingsView = {
  provider: string
  model: string | null
  auth: AuthFormId | null
  configured: boolean
  source: CredentialOrigin | 'none'
  error?: string
}

export interface LocalSettings {
  providers(): ProviderInfo[]
  view(): SettingsView
  /** Validates `{ provider, model?, auth?, credential? }`, writes the settings file and switches the chat provider; throws `SettingsInputError`. */
  save(body: Record<string, unknown>): Promise<SettingsView>
  /** Forgets the selected provider's saved credential; the environment's, if any, applies again. */
  removeCredential(): Promise<SettingsView>
  /** Deletes the settings file: the environment alone configures the server again. */
  reset(): Promise<SettingsView>
}

export interface LocalProviderStart {
  env?: Env
  cwd?: string
  /** The server's data directory: Pi's runtime goes to `<dataDir>/rt`, its private state to `<dataDir>/pi`, settings to `<dataDir>/settings.json`. */
  dataDir: string
  /** The server's SQLite file; Pi session ids are kept there by chat session. */
  databasePath: string
  /** Where saved settings live, given the settings file path. Default: that file alone. */
  settingsSource?: (settingsPath: string) => SettingsSource
  /**
   * Tests only. A provider replaces whatever Pi the settings or environment select, credential or not. A function receives
   * the selected provider, credential included, and is called only when one resolved.
   */
  pi?: PiProvider | ((selected: PiProvider) => PiProvider)
  /** For the default workspace root; default the running platform and the user's home. */
  platform?: NodeJS.Platform
  home?: string
  fakeDelayMs?: number
  onAudit?: (entry: BridgeAuditEntry) => void
  log?: (line: string) => void
}

export interface LocalProvider {
  /** Stable for the server's life; it runs each chat on the provider selected when the chat starts. */
  provider: SandboxProvider
  /** Updated in place when the settings change. */
  config: ServerConfig
  /** The runtime Pi runs under and the per-session Pi provider, when Pi is active. */
  readonly runtime?: LocalRuntime
  readonly pi?: SessionPiProvider
  settings: LocalSettings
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

function describe(config: ServerConfig): string {
  const credential = config.credentialSource === 'settings' ? 'settings' : config.credential
  const model = config.piProvider === undefined || config.piProvider === 'anthropic' ? `model ${config.model}` : `${config.piProvider} model ${config.model}`
  const active =
    config.provider === 'fake'
      ? 'fake'
      : config.error === undefined
        ? `pi (${model}${credential === undefined ? '' : `, credential from ${credential}`})`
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
function unavailable(reason: string): SandboxProvider {
  return {
    async *run() {
      throw new SandboxRunError(`Pi is unavailable: ${reason}`)
    },
  }
}

type Active = { provider: SandboxProvider; pi?: SessionPiProvider }

/**
 * Picks the chat provider from the settings file, else the environment, and logs one line naming it; saving settings picks
 * again without a restart, closing the running Pi hosts. A Pi that cannot run stays `pi` and reports why; it never becomes `fake`.
 */
export async function startLocalProvider({ env = process.env, cwd = process.cwd(), dataDir, databasePath, settingsSource, pi, platform, home, fakeDelayMs, onAudit, log = console.log }: LocalProviderStart): Promise<LocalProvider> {
  requestedProvider(env)
  const workspaces = workspaceRoot(env, cwd, { ...(platform && { platform }), ...(home !== undefined && { home }) })
  const settingsPath = join(resolve(dataDir), 'settings.json')
  if (inside(canonical(settingsPath), canonical(workspaces.root))) {
    throw new Error(`The settings file ${settingsPath} would be inside the workspace root ${workspaces.root}, where agent tools can read it. Set BANGENT_DB to a path outside the workspace root.`)
  }
  const store = settingsSource ? settingsSource(settingsPath) : new SettingsStore({ path: settingsPath })
  const config: ServerConfig = { provider: 'fake', requestedProvider: 'fake', configured: true, workspaceRoot: workspaces.root, workspaceRootSource: workspaces.source }
  const fake = createFakePiProvider({ delayMs: fakeDelayMs })
  const runtimeDir = join(dataDir, 'rt')
  let runtime: LocalRuntime | undefined
  let piSessions: PiSessionStore | undefined
  let selection: Selection = { kind: 'fake' }
  let active: Active = { provider: fake }
  let generation = 0
  let switching: Promise<unknown> = Promise.resolve()
  const owners = new Map<string, SandboxProvider>()

  async function openPiRuntime(): Promise<string | undefined> {
    if (runtime) return undefined
    const problem = piStartProblem(runtimeDir)
    if (problem !== undefined) return problem
    try {
      runtime = await openRuntime({ dataDir: runtimeDir, bridge: { approval: askApproval, ...(onAudit && { onAudit }) } })
    } catch (error) {
      return `the runtime at ${runtimeDir} did not open: ${error instanceof Error ? error.message : String(error)}`
    }
    piSessions = new PiSessionStore({ path: databasePath })
    return undefined
  }

  async function activate(): Promise<void> {
    const current = ++generation
    const previous = active
    active = { provider: fake }
    await previous.pi?.close()
    selection = selectProvider(env, store.get())
    for (const key of ['error', 'credential', 'credentialSource', 'piProvider', 'model'] as const) delete config[key]
    if (selection.kind === 'fake') {
      Object.assign(config, { provider: 'fake', requestedProvider: 'fake', configured: true })
      assertEffective(config, 'fake')
      log(describe(config))
      return
    }
    Object.assign(config, { provider: 'pi', requestedProvider: 'pi', piProvider: selection.id, model: selection.model, configured: selection.provider !== undefined || selection.missing !== true })
    if (selection.source !== 'none') config.credentialSource = selection.source
    if (selection.credential !== undefined) config.credential = selection.credential
    const failed = (error: string) => {
      config.error = error
      assertEffective(config, 'pi')
      log(describe(config))
      active = { provider: unavailable(error) }
    }
    let chosen: PiProvider
    if (typeof pi === 'object') {
      chosen = pi
      Object.assign(config, { piProvider: pi.provider, model: pi.model, configured: true })
      delete config.credential
      delete config.credentialSource
    } else if (selection.provider === undefined) return failed(selection.error ?? noCredential)
    else chosen = typeof pi === 'function' ? pi(selection.provider) : selection.provider
    const problem = await openPiRuntime()
    if (problem !== undefined) return failed(problem)
    const provider = createSessionPiProvider({
      runtime: runtime!,
      sessions: piSessions!,
      workspaceRoot: workspaces.root,
      stateRoot: join(dataDir, 'pi'),
      provider: chosen,
      onOutcome: (error) => {
        if (current !== generation) return
        if (error === undefined) delete config.error
        else config.error = error
      },
    })
    assertEffective(config, 'pi')
    log(describe(config))
    active = { provider, pi: provider }
  }

  /** Runs `change` and the switch after every earlier one; a failed change leaves the provider as it was. */
  function switchAfter(change: () => void): Promise<SettingsView> {
    const next = switching.then(async () => {
      change()
      await activate()
      return view()
    })
    switching = next.catch(() => {})
    return next
  }

  function view(): SettingsView {
    const base = { configured: config.configured, ...(config.error !== undefined && { error: config.error }) }
    if (selection.kind === 'fake') return { provider: fakeProviderId, model: null, auth: null, source: 'none', ...base }
    return { provider: selection.id, model: selection.model, auth: selection.auth, source: selection.source, ...base }
  }

  await activate()

  const ownerOf = (runId: string) => owners.get(runId) ?? active.provider
  const facade: SandboxProvider = {
    async *run(input) {
      await switching
      const provider = active.provider
      owners.set(input.runId, provider)
      try {
        yield* provider.run(input)
      } finally {
        owners.delete(input.runId)
      }
    },
    get respond() {
      if (!active.provider.respond) return undefined
      return (answer: ApprovalAnswer) => ownerOf(answer.runId).respond?.(answer) ?? false
    },
    get stop() {
      if (!active.provider.stop) return undefined
      return (runId: string) => ownerOf(runId).stop?.(runId) ?? false
    },
    get workspaceOf() {
      const provider = active.provider
      if (!provider.workspaceOf) return undefined
      return (chatId: string, userId?: string) => provider.workspaceOf!(chatId, userId)
    },
  }

  return {
    provider: facade,
    config,
    get runtime() {
      return active.pi ? runtime : undefined
    },
    get pi() {
      return active.pi
    },
    settings: {
      providers: () => catalogue.map(({ id, label, auth, models }) => ({ id, label, auth: auth.map((form) => ({ id: form.id, label: form.label })), models: [...models] })),
      view,
      save: (body) => switchAfter(() => store.save(nextSettings(store.get(), body))),
      removeCredential: () =>
        switchAfter(() => {
          const settings = store.get()
          if (settings) store.save(withoutCredential(settings, settings.provider))
        }),
      reset: () => switchAfter(() => store.delete()),
    },
    async close() {
      await switching
      generation++
      await active.pi?.close()
      active = { provider: fake }
      await runtime?.close()
      piSessions?.close()
      runtime = undefined
      piSessions = undefined
    },
  }
}
