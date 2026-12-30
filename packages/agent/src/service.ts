import { modelKey } from '@bangent/protocol';
import type { CatalogModel, DiagnosticsReport, ModelRef, PiExtension, ProviderName, ServerConfig, SettingsView, WorkspaceRootSource } from '@bangent/protocol';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createBangentExtension, createUploadExtension, platformOrigin } from '@bangent/pi-extension-bangent';
import type { PlatformConnection } from '@bangent/pi-extension-bangent';
import { PlatformAccess } from '@bangent/internal/platform-access'
import { SandboxClient } from '@bangent/sandbox'
import { startFakeModel } from './fake'
import { AgentDir, fileStamp } from './pi/agent-dir'
import { assertPiVersion } from './pi/cli'
import type { Sandbox } from './pi/sandbox-tools'
import { checkPullRequest, checkRequired } from './follow-ups/checks'
import { followUpExtension } from './follow-ups/extension'
import { briefExtension } from './pi/project-brief'
import { ProjectMemory } from './pi/project-memory'
import { SessionHosts } from './pi/hosts'
import { DEFAULT_NPM_TIMEOUT_MS, installedExtensions, isPackageName, packageExtensionPaths, runNpm } from './pi/npm-extensions'
import { probePi } from './pi/probe';
import type { PiProbe } from './pi/probe';
import { ProjectTrust } from './pi/trust'
import { Projects } from './projects/projects'
import { modelOf, modelOverridesOf, providerEditOf, providerIdOf, SettingsInputError, thinkingOf } from './settings/input'
import { moveSavedSettings } from './settings/legacy'

type Env = Record<string, string | undefined>

/** `BANGENT_PROVIDER=fake|pi`, default `fake`. Anything else throws. */
export function requestedProvider(env: Env): ProviderName {
  const raw = env.BANGENT_PROVIDER ?? ''
  if (raw !== '' && raw !== 'fake' && raw !== 'pi') {throw new Error(`BANGENT_PROVIDER must be "fake" or "pi", got ${JSON.stringify(raw)}.`)}
  return raw === 'pi' ? 'pi' : 'fake'
}

/** Variables an earlier server read, and what replaces each. */
function assertNoRemovedVariables(env: Env, agent: AgentDir): void {
  const replaced = {
    BANGENT_PI: 'use BANGENT_PROVIDER=fake|pi',
    BANGENT_PI_MODEL: `choose the model in Settings, or set defaultProvider and defaultModel in ${agent.settingsPath}`,
    BANGENT_PI_AGENT_DIR: 'Pi reads PI_CODING_AGENT_DIR, as the CLI does',
  }
  for (const [name, instead] of Object.entries(replaced)) {
    if ((env[name] ?? '') !== '') {throw new Error(`${name} is no longer read: ${instead}, then unset ${name}.`)}
  }
}

/** The default platform project: a normal project under the workspace root that holds Pi's platform files. */
export const platformProjectName = 'platform'

/**
 * Pi's agent directory, the platform's configuration of Pi: `PI_CODING_AGENT_DIR` when the deployment names one (`~`
 * expanded), else the `platform` project under the workspace root. Never the server user's own `~/.pi/agent`.
 */
export function platformAgentDir(env: Env, workspaceRoot: string, home = homedir()): string {
  const raw = env.PI_CODING_AGENT_DIR ?? ''
  if (raw === '') {return resolve(workspaceRoot, platformProjectName)}
  return resolve(raw === '~' ? home : raw.startsWith('~/') ? join(home, raw.slice(2)) : raw)
}

const platformAgentsFile = `# bangent platform

This project is the server's platform configuration for Pi. It is a normal project, but every session's agent directory points here by default.

- \`models.json\`: providers, endpoints, models and keys. Keys are private.
- \`settings.json\`: \`defaultProvider\` and \`defaultModel\`.
- \`extensions/\`, \`skills/\`, \`prompts/\`: loaded by every session.
- \`sessions/\`: Pi's session files; do not move them.

Change a model, a default or a provider here, or in Settings. A running prompt is not cut; the next prompt uses the new files. Do not copy a key into a message, a commit or another project.
`

const platformReadmeFile = `# Platform

This project holds bangent's platform configuration for Pi: \`models.json\`, \`settings.json\`, extensions, skills, prompts and sessions. It is the default agent directory; \`PI_CODING_AGENT_DIR\` overrides it. Edit a model or key in Settings, or ask the agent in this project. Changes apply from the next prompt. Keep this project private: \`models.json\` may contain keys.
`

/** Writes the platform project's instructions once; never overwrites files the owner edited. */
function ensurePlatformProject(path: string): void {
  for (const [name, content] of [['AGENTS.md', platformAgentsFile], ['README.md', platformReadmeFile]] as const) {
    const file = join(path, name)
    if (!existsSync(file)) {writeFileSync(file, content, { mode: 0o600 })}
  }
}

export type Platform = { platform: NodeJS.Platform; home: string; env: Env }

/** The user's data directory, outside any project: `~/.local/share`, `~/Library/Application Support` or `%LOCALAPPDATA%`, then `bangent/workspaces`. */
export function defaultWorkspaceRoot({ platform, home, env }: Platform): string {
  if (platform === 'darwin') {return join(home, 'Library', 'Application Support', 'bangent', 'workspaces')}
  if (platform === 'win32') {return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'bangent', 'workspaces')}
  return join(home, '.local', 'share', 'bangent', 'workspaces')
}

/** The Git repository holding `dir`: the nearest of it and its ancestors with a `.git` directory or worktree file. */
export function repositoryOf(dir: string): string | undefined {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) {return at}
    if (dirname(at) === at) {return undefined}
  }
}

/** `path` with its longest existing prefix resolved through symbolic links. */
function canonical(path: string): string {
  const missing: Array<string> = []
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
 * working directory is refused: projects never nest in the product's repository, and Pi there would read its `AGENTS.md`.
 */
export function workspaceRoot(env: Env, cwd: string, { platform = process.platform, home = homedir() }: { platform?: NodeJS.Platform; home?: string } = {}) {
  const raw = env.BANGENT_WORKSPACE_ROOT ?? ''
  if (raw !== '' && !isAbsolute(raw)) {throw new Error(`BANGENT_WORKSPACE_ROOT must be an absolute path, got ${JSON.stringify(raw)}.`)}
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

export type AgentDiagnostics = Pick<DiagnosticsReport, 'agent' | 'sandbox' | 'model'>

export interface Settings {
  /** The configuration, after Pi's files are read again if they changed. */
  config(): Promise<ServerConfig>
  view(): Promise<SettingsView>
  /** Sanitized readiness & connectivity check for agent, sandbox and default model. Never includes secrets, URLs or paths. */
  diagnostics(options?: { signal?: AbortSignal }): Promise<AgentDiagnostics>
  /** Edits `providers.<id>` in `models.json`; throws `SettingsInputError`. */
  setProvider(provider: string, body: Parameters<typeof providerEditOf>[0]): Promise<SettingsView>
  /** Removes `providers.<id>` from `models.json`. */
  removeProvider(provider: string): Promise<SettingsView>
  /** Sets `defaultProvider` and `defaultModel` in `settings.json` from `{ provider, model }`, a model Pi can use, and its level from `thinking` when given. */
  setModel(body: Parameters<typeof modelOf>[0] & { thinking?: unknown }): Promise<SettingsView>
  /** Replaces the top-level `modelOverrides` in `models.json`. */
  setModelOverrides(body: Parameters<typeof modelOverridesOf>[0]): Promise<SettingsView>
  extensions(): Promise<Array<PiExtension>>
  addExtension(name: string): Promise<Array<PiExtension>>
  removeExtension(name: string): Promise<Array<PiExtension>>
}

export interface PiServiceStart {
  env?: Env
  cwd?: string
  /** The server's data directory, beside the database. */
  dataDir: string
  databasePath: string
  /** Pi's agent directory; default `platformAgentDir`. */
  agentDir?: string
  /** For the default workspace root; default the running platform and the user's home. */
  platform?: NodeJS.Platform
  home?: string
  /** How long an unwatched, idle Pi stays up; `BANGENT_PI_IDLE_MS`, default 10 minutes. */
  idleMs?: number
  /** Timeout for `npm install`/`npm uninstall` when managing Pi extensions; `BANGENT_NPM_TIMEOUT_MS`, default 120s. */
  npmTimeoutMs?: number
  /** Timeout for probing remote sandbox `/health` during diagnostics; default 2.5s. */
  diagnosticsTimeoutMs?: number
  /** How requests reach the sandbox named by `BANGENT_SANDBOX_URL`; tests pass its handler. Default: the network. */
  sandboxFetch?: (request: Request) => Promise<Response>
  platformFetch?: PlatformConnection['fetch']
  apiPort?: number
  log?: (line: string) => void
}

export interface PiService {
  /** Updated in place when Pi's files change. */
  config: ServerConfig
  settings: Settings
  protectedPaths?: Array<string>
  platformAccess?: PlatformAccess
  memory?: ProjectMemory
  redact: (text: string) => string
  /** One synchronous batch of summaries shares a single read of the current provider settings. */
  redactor: () => (text: string) => string
  followUp: {
    check: (cwd: string, repo: string, pr: number, signal: AbortSignal) => ReturnType<typeof checkPullRequest>
    required: (cwd: string, repo: string, pr: number, signal: AbortSignal) => ReturnType<typeof checkRequired>
  }
  hosts: SessionHosts
  projects: Projects
  trust: ProjectTrust
  agentDir: string
  /** Stops every Pi, running ones as Stop does. */
  close(): Promise<void>
  /** For a process about to exit: idle Pis close, running ones are left in flight for the next process (ADR 0020). */
  suspend(): Promise<void>
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

function extensionNameOf(value: string): string {
  const name = value.trim()
  if (!isPackageName(name)) {
    throw new SettingsInputError('Enter a valid npm package name, such as @scope/pi-extension.')
  }
  return name
}

function ensureNpmProject(npmDir: string): void {
  mkdirSync(npmDir, { recursive: true, mode: 0o700 })
  const manifestPath = join(npmDir, 'package.json')
  if (!existsSync(manifestPath)) {writeFileSync(manifestPath, '{\n  "name": "pi-extensions",\n  "private": true,\n  "dependencies": {}\n}\n', { mode: 0o600 })}
}

function readExtensions(npmDir: string): Array<PiExtension> {
  return installedExtensions(npmDir).map(({ name, version }) => ({ name, version }))
}

function npmTimeoutOf(env: Env, override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {return override}
  const parsed = Number(env.BANGENT_NPM_TIMEOUT_MS)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_NPM_TIMEOUT_MS
}

const joined = (reasons: Array<string | undefined>) =>
  reasons
    .flatMap((reason) => reason === undefined ? [] : [reason.replace(/\.$/, '')])
    .join('; ')

function describe(config: ServerConfig, sandboxUrl: string | undefined): string {
  const state =
    config.status === 'ready'
      ? `${config.provider} (${config.model}${config.error === undefined ? '' : `; ${config.error}`})`
      : `${config.provider} ${config.status === 'unavailable' ? 'is unavailable' : 'has no model'}: ${config.error}`
  return `bangent provider: ${state} (requested=${config.requestedProvider}, effective=${config.provider}); Pi's files in ${config.agentDir}; projects in ${config.workspaceRoot} (${config.workspaceRootSource}); tools act ${sandboxUrl ? `in the sandbox at ${sandboxUrl}` : 'in this process'}`
}

/**
 * The sandbox Pi's tools act in, from `BANGENT_SANDBOX_URL` and `BANGENT_SANDBOX_TOKEN` (ADR 0019); none when the URL is unset,
 * and Pi's tools act in this process, as the CLI's do. A URL without a usable token stops the start.
 */
function sandboxOf(env: Env, fetcher?: (request: Request) => Promise<Response>): Sandbox | undefined {
  const url = env.BANGENT_SANDBOX_URL ?? ''
  if (url === '') {return undefined}
  const token = env.BANGENT_SANDBOX_TOKEN ?? ''
  if (token.length < 16) {throw new Error('BANGENT_SANDBOX_URL is set but BANGENT_SANDBOX_TOKEN is missing or shorter than 16 characters; set the secret the sandbox expects.')}
  return { client: new SandboxClient({ url, token, ...(fetcher && { fetch: fetcher }) }) }
}

/** Files Pi reads only when it starts, besides `models.json` and `settings.json` (`pi docs/configuration.md`). */
const agentStartFiles = ['AGENTS.md', 'SYSTEM.md', 'APPEND_SYSTEM.md', 'extensions', 'skills', 'prompts']
const projectStartFiles = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md', '.pi', '.pi/settings.json', '.pi/extensions', '.pi/skills', '.pi/prompts', '.agents/skills']

type Probed = { version: string; model?: ModelRef; models: Array<CatalogModel>; problem?: string }

const DEFAULT_DIAGNOSTICS_TIMEOUT_MS = 2500

type SplitModelRef = Pick<DiagnosticsReport['model'], 'provider' | 'model'>

function splitModelRef(value: string | undefined): SplitModelRef {
  if (!value) {return { provider: null, model: null }}
  const slash = value.indexOf('/')
  if (slash <= 0 || slash === value.length - 1) {return { provider: null, model: null }}
  return { provider: value.slice(0, slash), model: value.slice(slash + 1) }
}

/**
 * Pi in the server, through its SDK, composed as the `pi` CLI composes it: in the session's project directory, with the
 * platform's agent directory and the server's environment, every built-in tool, extension, skill and prompt template on.
 * `BANGENT_PROVIDER=fake` runs the same Pi on a local stub model. The server asks Pi which model it starts on at start and
 * whenever its files change, and logs one line naming the result.
 */
function abortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason
  if (reason instanceof Error) {return reason}
  const error = new Error(typeof reason === 'string' && reason !== '' ? reason : 'The diagnostics request was aborted.')
  error.name = 'AbortError'
  return error
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {return promise}
  if (signal.aborted) {return Promise.reject(abortError(signal))}
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(abortError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolvePromise(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        rejectPromise(error)
      },
    )
  })
}

export async function startPiService({ env = process.env, cwd = process.cwd(), dataDir, databasePath, agentDir: agentDirOption, platform, home, idleMs, npmTimeoutMs, diagnosticsTimeoutMs = DEFAULT_DIAGNOSTICS_TIMEOUT_MS, sandboxFetch, platformFetch, apiPort = Number(env.PORT ?? 3000), log = (line) => { process.stdout.write(`${line}\n`) } }: PiServiceStart): Promise<PiService> {
  const npmOptions = { env: { PATH: env.PATH ?? process.env.PATH, HOME: home ?? env.HOME ?? process.env.HOME }, timeoutMs: npmTimeoutOf(env, npmTimeoutMs) }
  const requested = requestedProvider(env)
  const workspaces = workspaceRoot(env, cwd, { ...(platform && { platform }), ...(home !== undefined && { home }) })
  const projects = new Projects(workspaces.root)
  const agent = new AgentDir(agentDirOption ?? platformAgentDir(env, workspaces.root, home))
  const npmDir = join(agent.path, 'npm')
  if (agentDirOption === undefined && (env.PI_CODING_AGENT_DIR ?? '') === '') {ensurePlatformProject(agent.path)}
  assertNoRemovedVariables(env, agent)
  const moved = moveSavedSettings({ databasePath, dataDir, agent })
  if (moved !== undefined) {log(moved)}

  const sandbox = sandboxOf(env, sandboxFetch)
  const platformAccess = new PlatformAccess(env.BANGENT_API_KEY)
  const baseUrl = platformOrigin(env.BANGENT_BASE_URL || `http://127.0.0.1:${apiPort}`)
  const fake = requested === 'fake' ? startFakeModel() : undefined
  const upload = createUploadExtension({ readFile: (path) => (sandbox ? sandbox.client.readFile(path) : Bun.file(path).bytes()) })
  const host = { extensions: fake ? [fake.extension] : [], ...(fake && { model: fake.model }), ...(sandbox && { sandbox }) }

  const config: ServerConfig = { provider: requested, requestedProvider: requested, status: 'ready', agentDir: agent.path, workspaceRoot: projects.root, workspaceRootSource: workspaces.source }
  let startProblem: string | undefined
  try {
    assertPiVersion()
  } catch (error) {
    startProblem = message(error)
  }
  let probed: Probed | undefined
  let probing: Promise<void> | undefined
  let lastLine: string | undefined
  let writes: Promise<unknown> = Promise.resolve()

  const agentVersion = () => [agent.version(), fileStamp(join(npmDir, 'package.json')), fileStamp(join(npmDir, 'package-lock.json')), ...packageExtensionPaths(agent.path)].join('|')
  const noModel = () => `no model is available: add a provider and its key in Settings or in ${agent.modelsPath}`
  const redactor = () => {
    const secrets = agent.secrets()
    return (text: string) => secrets.reduce((out, secret) => out.split(secret).join('[redacted]'), text)
  }
  const redact = (text: string) => redactor()(text)

  function publish(): void {
    delete config.model
    delete config.error
    if (startProblem !== undefined) {
      config.status = 'unavailable'
      config.error = startProblem
    } else if (probed?.model === undefined) {
      config.status = 'needs-setup'
      config.error = joined([probed?.problem, noModel()])
    } else {
      config.status = 'ready'
      config.model = modelKey(probed.model)
      if (probed.problem !== undefined) {config.error = probed.problem}
    }
  }

  /** Reads Pi's files and asks Pi about them; a file the server cannot parse is named by the server, never quoted by Pi. */
  async function probeOnce(): Promise<void> {
    const version = agentVersion()
    const problems: Array<string> = []
    let modelsParsed = true
    try {
      agent.models()
    } catch (error) {
      modelsParsed = false
      problems.push(message(error))
    }
    let settings: ReturnType<AgentDir['settings']> = {}
    try {
      settings = agent.settings()
    } catch (error) {
      problems.push(message(error))
    }
    let probe: PiProbe | undefined
    try {
      probe = await probePi({ cwd: projects.root, agentDir: agent.path, ...host })
      if (modelsParsed) {problems.push(...probe.warnings)}
    } catch (error) {
      problems.push(`Pi did not start on ${agent.path}: ${message(error)}`)
    }
    const { defaultProvider, defaultModel } = settings
    if (probe?.model && typeof defaultProvider === 'string' && typeof defaultModel === 'string' && !probe.models.some((m) => m.provider === defaultProvider && m.id === defaultModel)) {
      problems.push(`${agent.settingsPath} names ${defaultProvider}/${defaultModel}, which Pi cannot use; it starts on ${probe.model.provider}/${probe.model.id}`)
    }
    probed = { version, ...(probe?.model && { model: probe.model }), models: probe?.models ?? [], ...(problems.length > 0 && { problem: redact(joined(problems)) }) }
    publish()
    const line = describe(config, sandbox && env.BANGENT_SANDBOX_URL)
    if (line !== lastLine) {log((lastLine = line))}
  }

  /** Probes again while Pi's files differ from the ones last probed. */
  async function refresh(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {throw abortError(signal)}
    if (startProblem !== undefined) {return}
    for (let round = 0; round < 3 && probed?.version !== agentVersion(); round++) {
      if (signal?.aborted) {throw abortError(signal)}
      probing ??= probeOnce().finally(() => {
        probing = undefined
      })
      await raceAbort(probing, signal)
    }
  }

  if (startProblem === undefined) {await refresh()}
  else {
    publish()
    log(describe(config, sandbox && env.BANGENT_SANDBOX_URL))
  }

  const hostIdleMs = idleMs ?? (Number(env.BANGENT_PI_IDLE_MS) || 10 * 60_000)
  const delay = Number(env.BANGENT_MEMORY_IDLE_MS ?? Math.min(90_000, hostIdleMs / 2))
  const memory = new ProjectMemory(join(dataDir, 'project-memory'), delay > 0 && delay < hostIdleMs ? delay : 0, log)
  const hosts = new SessionHosts({
    start: (spec, sessionId) => {
      const projectId = projects.idOf(spec.cwd)
      const context = () => ({ sessionId: sessionId(), projectId })
      const commandEnv = () => ({ BANGENT_BASE_URL: baseUrl, BANGENT_API_KEY: platformAccess.sessionKey(sessionId()), BANGENT_SESSION_ID: sessionId(), BANGENT_PROJECT_ID: projectId })
      const factory = createBangentExtension({ baseUrl, apiKey: platformAccess.ownerKey, context, fetch: platformFetch })
      const brief = spec.brief ? [{ name: 'project-brief', factory: briefExtension(spec.brief, projectId, redact, sessionId, memory) }] : []
      const followUps = spec.followUps ? [{ name: 'follow-ups', factory: followUpExtension(spec.followUps, sessionId, redact, !!sandbox) }] : []
      return { ...host, agentDir: agent.path, redact, extensions: [...host.extensions, ...brief, ...followUps, { name: 'bangent', factory }, { name: 'upload', factory: upload }], commandEnv, ...(sandbox && { sandbox: { ...sandbox, commandEnv } }) }
    },
    version: (sessionCwd) => [agentVersion(), ...agentStartFiles.map((name) => fileStamp(join(agent.path, name))), ...projectStartFiles.map((name) => fileStamp(join(sessionCwd, name)))].join('|'),
    idleMs: hostIdleMs,
    log,
  })

  const trust = new ProjectTrust(agent.path, () => {
    try {
      return agent.settings().defaultProjectTrust
    } catch {
      return undefined
    }
  })

  function view(): SettingsView {
    let providers: SettingsView['providers'] = []
    let modelOverrides: SettingsView['modelOverrides'] = {}
    let fileError: string | undefined
    try {
      const models = agent.models()
      providers = Object.entries(models.providers).map(([id, entry]) => {
        const { apiKey, ...config } = entry
        return { id, key: apiKey !== undefined, config }
      })
      modelOverrides = agent.modelOverrides()
    } catch (error) {
      fileError = message(error)
    }
    const error = config.error ?? fileError
    return {
      provider: config.provider,
      status: config.status,
      model: config.model ?? null,
      providers,
      models: probed?.models ?? [],
      modelOverrides,
      agentDir: agent.path,
      ...(error !== undefined && { error }),
    }
  }

  function changeExtensions(apply: () => Promise<Array<PiExtension>>): Promise<Array<PiExtension>> {
    const next = writes.then(async () => {
      const result = await apply()
      await refresh()
      return result
    })
    writes = next.catch(() => {})
    return next
  }

  /** One change to Pi's files at a time, each followed by a probe of the result. */
  function change(apply: () => void | Promise<void>): Promise<SettingsView> {
    const next = writes.then(async () => {
      await apply()
      await refresh()
      return view()
    })
    writes = next.catch(() => {})
    return next
  }

  async function probeSandbox(signal?: AbortSignal): Promise<DiagnosticsReport['sandbox']> {
    if (signal?.aborted) {throw abortError(signal)}
    if (!sandbox) {
      return { status: 'ok', mode: 'local', latencyMs: 0, code: 'local' }
    }
    const startedAt = performance.now()
    const controller = new AbortController()
    let timedOut = false
    try {
      const ok = await new Promise<boolean>((resolvePromise, rejectPromise) => {
        const onAbort = () => {
          clearTimeout(timer)
          controller.abort()
          rejectPromise(abortError(signal))
        }
        const timer = setTimeout(() => {
          timedOut = true
          signal?.removeEventListener('abort', onAbort)
          controller.abort()
          rejectPromise(new Error('timeout'))
        }, diagnosticsTimeoutMs)
        if (signal?.aborted) {
          onAbort()
          return
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        sandbox.client.health({ signal: controller.signal }).then(
          (value) => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            resolvePromise(value)
          },
          (error: unknown) => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            rejectPromise(error instanceof Error ? error : new Error('sandbox-unreachable'))
          },
        )
      })
      if (signal?.aborted) {throw abortError(signal)}
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt))
      return ok
        ? { status: 'ok', mode: 'remote', latencyMs, code: 'remote' }
        : { status: 'unreachable', mode: 'remote', latencyMs, code: 'sandbox-unreachable' }
    } catch {
      if (signal?.aborted) {throw abortError(signal)}
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt))
      return {
        status: 'unreachable',
        mode: 'remote',
        latencyMs,
        code: timedOut ? 'timeout' : 'sandbox-unreachable',
      }
    }
  }

  async function diagnostics(options?: { signal?: AbortSignal }): Promise<AgentDiagnostics> {
    const signal = options?.signal
    if (signal?.aborted) {throw abortError(signal)}
    const sandboxResult = await probeSandbox(signal)
    if (signal?.aborted) {throw abortError(signal)}
    await refresh(signal)
    if (signal?.aborted) {throw abortError(signal)}
    if (config.status === 'ready') {
      const { provider, model } = splitModelRef(config.model)
      return {
        agent: { status: 'ok', latencyMs: 0, code: 'ready' },
        sandbox: sandboxResult,
        model: { status: 'ready', provider, model, code: 'ready' },
      }
    }
    if (config.status === 'needs-setup') {
      return {
        agent: { status: 'needs-setup', latencyMs: 0, code: 'needs-setup' },
        sandbox: sandboxResult,
        model: { status: 'needs-setup', provider: null, model: null, code: 'needs-setup' },
      }
    }
    return {
      agent: { status: 'unreachable', latencyMs: 0, code: 'pi-unavailable' },
      sandbox: sandboxResult,
      model: { status: 'unavailable', provider: null, model: null, code: 'pi-unavailable' },
    }
  }

  return {
    config,
    platformAccess,
    protectedPaths: [dataDir, databasePath],
    memory,
    redact,
    redactor,
    followUp: {
      check: (cwd, repo, pr, signal) => checkPullRequest(sandbox, cwd, repo, pr, signal),
      required: (cwd, repo, pr, signal) => checkRequired(sandbox, cwd, repo, pr, signal),
    },
    hosts,
    projects,
    trust,
    agentDir: agent.path,
    settings: {
      config: async () => {
        await refresh()
        return config
      },
      view: async () => {
        await refresh()
        return view()
      },
      diagnostics,
      setProvider: (id, body) => change(() => agent.setProvider(providerIdOf(id), providerEditOf(body))),
      removeProvider: (id) =>
        change(() => {
          const provider = providerIdOf(id)
          if (!agent.removeProvider(provider)) {throw new SettingsInputError(`${agent.modelsPath} has no provider ${provider}.`)}
        }),
      setModel: (body) =>
        change(async () => {
          await refresh()
          const models = probed?.models ?? []
          const model = modelOf(body, models)
          const thinking = thinkingOf(body, models.find((entry) => entry.provider === model.provider && entry.id === model.id)?.thinkingLevels ?? [])
          agent.setDefaultModel(model.provider, model.id)
          if (thinking !== undefined) {agent.setModelThinkingLevel(model.provider, model.id, thinking)}
        }),
      setModelOverrides: (body) => change(() => agent.setModelOverrides(modelOverridesOf(body))),
      extensions: async () => readExtensions(npmDir),
      addExtension: (name) => changeExtensions(async () => {
        const packageName = extensionNameOf(name)
        ensureNpmProject(npmDir)
        await runNpm(['install', '--ignore-scripts', '--save', '--save-exact', packageName], { cwd: npmDir, ...npmOptions })
        const extensions = readExtensions(npmDir)
        if (!extensions.some((extension) => extension.name === packageName)) {
          await runNpm(['uninstall', '--ignore-scripts', packageName], { cwd: npmDir, ...npmOptions })
          throw new SettingsInputError(`${packageName} is not a Pi extension package.`)
        }
        return extensions
      }),
      removeExtension: (name) => changeExtensions(async () => {
        const packageName = extensionNameOf(name)
        const extensions = readExtensions(npmDir)
        if (!extensions.some((extension) => extension.name === packageName)) {throw new SettingsInputError(`${packageName} is not an installed Pi extension.`)}
        await runNpm(['uninstall', '--ignore-scripts', packageName], { cwd: npmDir, ...npmOptions })
        return readExtensions(npmDir)
      }),
    },
    async close() {
      await writes
      await probing?.catch(() => {})
      await memory.close()
      await hosts.close()
      fake?.stop()
    },
    async suspend() {
      await writes
      await probing?.catch(() => {})
      await memory.close()
      await hosts.suspend()
      fake?.stop()
    },
  }
}
