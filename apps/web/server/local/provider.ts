import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createFakePiProvider } from '../chat/fake-pi'
import { type SandboxProvider, SandboxRunError } from '../chat/types'
import { Layers } from '../layer'
import { AgentDir, createSessionPiProvider, fileStamp, type PiModelRef, type PiProbe, PiSessionStore, probePi, resolvePiCli, type SessionPiProvider } from '../pi'
import { askApproval, type BridgeAuditEntry, type LocalRuntime, maxSocketPath, openRuntime } from '../runtime'
import { apiKeyOf, modelOf, providerIdOf, SettingsInputError } from '../settings/input'
import { moveSavedSettings } from '../settings/legacy'

export type ProviderName = 'fake' | 'pi'
export type WorkspaceRootSource = 'env' | 'default'

/** `ready`: chats run. `needs-setup`: Pi has no model, which Settings or `models.json` fixes. `unavailable`: Pi cannot start at all. */
export type ProviderStatus = 'ready' | 'needs-setup' | 'unavailable'

/** What `GET /api/config` answers. Never a key. */
export type ServerConfig = {
  provider: ProviderName
  requestedProvider: ProviderName
  status: ProviderStatus
  /** `provider/id` of the model a new Pi chat starts on. */
  model?: string
  /** Pi's agent directory, whose `models.json` and `settings.json` configure it (ADR 0008). */
  agentDir?: string
  /** Why chats fail, or may: Pi cannot start, has no model, one of its files is unusable, or the last run failed. */
  error?: string
  workspaceRoot: string
  workspaceRootSource: WorkspaceRootSource
}

type Env = Record<string, string | undefined>

/** `BANGENT_PROVIDER=fake|pi`, default `fake`. Anything else throws. */
export function requestedProvider(env: Env): ProviderName {
  const raw = env.BANGENT_PROVIDER ?? ''
  if (raw !== '' && raw !== 'fake' && raw !== 'pi') throw new Error(`BANGENT_PROVIDER must be "fake" or "pi", got ${JSON.stringify(raw)}.`)
  return raw === 'pi' ? 'pi' : 'fake'
}

/** Variables an earlier server read, and what replaces each: Pi's own files (ADR 0008). */
function assertNoRemovedVariables(env: Env, agent: AgentDir): void {
  const replaced: Record<string, string> = {
    BANGENT_PI: 'use BANGENT_PROVIDER=fake|pi',
    BANGENT_PI_MODEL: `choose the model in Settings, or set defaultProvider and defaultModel in ${agent.settingsPath}`,
    BANGENT_PI_AGENT_DIR: `Pi's agent directory is ${agent.path}; copy the login's auth.json there`,
  }
  for (const [name, instead] of Object.entries(replaced)) {
    if ((env[name] ?? '') !== '') throw new Error(`${name} is no longer read: ${instead}, then unset ${name}.`)
  }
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

/** `GET /api/settings`. Never a key. */
export type SettingsView = {
  provider: ProviderName
  status: ProviderStatus
  /** `provider/id` a new Pi chat starts on, when Pi has one. */
  model: string | null
  /** The entries of `models.json`, and whether each has an `apiKey`. */
  providers: { id: string; key: boolean }[]
  /** The models Pi can use. */
  models: PiModelRef[]
  agentDir: string
  error?: string
}

export interface LocalSettings {
  /** The configuration, after Pi's files are read again if they changed. */
  config(): Promise<ServerConfig>
  view(): Promise<SettingsView>
  /** Sets `providers.<id>.apiKey` in `models.json` from `{ apiKey }`; throws `SettingsInputError`. */
  setKey(provider: string, body: Record<string, unknown>): Promise<SettingsView>
  /** Removes `providers.<id>` from `models.json`. */
  removeProvider(provider: string): Promise<SettingsView>
  /** Sets `defaultProvider` and `defaultModel` in `settings.json` from `{ provider, model }`, a model Pi can use. */
  setModel(body: Record<string, unknown>): Promise<SettingsView>
}

export interface LocalProviderStart {
  env?: Env
  cwd?: string
  /** The server's data directory: Pi's runtime is `<dataDir>/rt`, its chat state `<dataDir>/pi`, its agent directory `<dataDir>/agent` and the chats' layers `<dataDir>/layers`. */
  dataDir: string
  /** The server's SQLite file; Pi session ids are kept there by chat session. */
  databasePath: string
  /** Pi's agent directory; default `<dataDir>/agent`. `scripts/smoke-local.ts` runs a scratch server on the real one. */
  agentDir?: string
  /** Tests only: chats run Pi `--offline`, which the local fake provider allows. */
  piOffline?: boolean
  /** For the default workspace root; default the running platform and the user's home. */
  platform?: NodeJS.Platform
  home?: string
  fakeDelayMs?: number
  onAudit?: (entry: BridgeAuditEntry) => void
  log?: (line: string) => void
}

export interface LocalProvider {
  provider: SandboxProvider
  /** Updated in place when Pi's files or the last run change it. */
  config: ServerConfig
  /** The runtime Pi runs under and the per-session Pi provider, when Pi can start. */
  readonly runtime?: LocalRuntime
  readonly pi?: SessionPiProvider
  settings: LocalSettings
  close(): Promise<void>
}

function piStartProblem(runtimeDir: string): string | undefined {
  try {
    resolvePiCli()
  } catch (error) {
    return message(error)
  }
  if (!Bun.which('node')) return 'node is not on PATH; Pi runs with Node'
  const socket = join(resolve(runtimeDir), 'bridge', `${crypto.randomUUID()}.sock`)
  if (Buffer.byteLength(socket) > maxSocketPath) {
    return `tool socket paths under ${runtimeDir} are longer than ${maxSocketPath} bytes; set BANGENT_DB to a shorter path`
  }
  return undefined
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Reasons as one line: `a; b`, without the sentence stops that would read `a.; b`. */
const joined = (reasons: (string | undefined)[]) =>
  reasons
    .filter((reason): reason is string => reason !== undefined)
    .map((reason) => reason.replace(/\.$/, ''))
    .join('; ')

function describe(config: ServerConfig): string {
  const active =
    config.provider === 'fake'
      ? 'fake'
      : config.status === 'ready'
        ? `pi (${config.model}${config.error === undefined ? '' : `; ${config.error}`})`
        : `pi ${config.status === 'unavailable' ? 'is unavailable' : 'has no model'}: ${config.error}; chat requests answer with this error`
  const files = config.agentDir === undefined ? '' : `; Pi's files in ${config.agentDir}`
  return `bangent provider: ${active} (requested=${config.requestedProvider}, effective=${config.provider})${files}; workspaces in ${config.workspaceRoot} (${config.workspaceRootSource})`
}

type Probed = { version: string; model?: PiModelRef; models: PiModelRef[]; problem?: string }

/**
 * The chat provider `BANGENT_PROVIDER` names. `pi` runs every chat in the main folder, on a layer of its own over it (ADR 0010),
 * with Pi's agent directory `<dataDir>/agent`: its files say which models exist, with which keys, and which one a chat starts
 * on. The server asks Pi what it makes of them at start and whenever they change, and logs one line naming the result. A Pi
 * with no model, or one that cannot start, stays `pi` and answers every chat with the reason; it never becomes `fake`.
 */
export async function startLocalProvider({ env = process.env, cwd = process.cwd(), dataDir, databasePath, agentDir, piOffline = false, platform, home, fakeDelayMs, onAudit, log = console.log }: LocalProviderStart): Promise<LocalProvider> {
  const requested = requestedProvider(env)
  const workspaces = workspaceRoot(env, cwd, { ...(platform && { platform }), ...(home !== undefined && { home }) })
  const main = workspaces.root
  const agent = new AgentDir(resolve(agentDir ?? join(dataDir, 'agent')))
  const mainSkills = join(main, '.agents', 'skills')
  /** Where the skills Pi lists live outside the main folder, and for a chat in a folder of its own, outside it; `read` opens them by absolute path, read-only. */
  const readRoots = [...new Set([join(agent.path, 'skills'), mainSkills].flatMap((dir) => [resolve(dir), canonical(dir)]))]
  /**
   * What a Pi reads only when it starts, besides its settings: context and system prompt files and the skill and prompt lists,
   * of its agent directory and of the main folder, where it runs (`pi docs/configuration.md`).
   */
  const contextFiles = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']
  const startFiles = [
    ...contextFiles.map((name) => join(main, name)),
    ...['settings.json', 'SYSTEM.md', 'APPEND_SYSTEM.md', 'skills', 'prompts'].map((name) => join(main, '.pi', name)),
    mainSkills,
    ...[...contextFiles, 'SYSTEM.md', 'APPEND_SYSTEM.md', 'skills', 'prompts'].map((name) => join(agent.path, name)),
  ]
  assertNoRemovedVariables(env, agent)
  const moved = moveSavedSettings({ databasePath, dataDir, agent })
  if (moved !== undefined) log(moved)

  const config: ServerConfig = { provider: requested, requestedProvider: requested, status: 'ready', workspaceRoot: workspaces.root, workspaceRootSource: workspaces.source }
  const runtimeDir = join(dataDir, 'rt')
  let runtime: LocalRuntime | undefined
  let piSessions: PiSessionStore | undefined
  let pi: SessionPiProvider | undefined
  let startProblem: string | undefined
  let probed: Probed | undefined
  let probing: Promise<void> | undefined
  let lastRunError: string | undefined
  let lastLine: string | undefined
  let writes: Promise<unknown> = Promise.resolve()

  const noModel = () => `no model is available: add a provider and its key in Settings or in ${agent.modelsPath}`
  const redact = (text: string) => agent.secrets().reduce((out, secret) => out.split(secret).join('[redacted]'), text)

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
      config.model = `${probed.model.provider}/${probed.model.id}`
      const error = lastRunError ?? probed.problem
      if (error !== undefined) config.error = error
    }
  }

  /** Reads Pi's files and asks Pi about them; a file the server cannot parse is named by the server, never quoted by Pi. */
  async function probeOnce(): Promise<void> {
    const version = agent.version()
    const problems: string[] = []
    let modelsParsed = true
    try {
      agent.models()
    } catch (error) {
      modelsParsed = false
      problems.push(message(error))
    }
    let settings: Record<string, unknown> = {}
    try {
      settings = agent.settings()
    } catch (error) {
      problems.push(message(error))
    }
    let probe: PiProbe | undefined
    try {
      probe = await probePi({ agentDir: agent.path, stateDir: join(dataDir, 'pi', 'probe'), cwd: main })
      if (modelsParsed) problems.push(...probe.warnings)
    } catch (error) {
      problems.push(`Pi did not start on ${agent.path}: ${message(error)}`)
    }
    const { defaultProvider, defaultModel } = settings
    if (probe?.model && typeof defaultProvider === 'string' && typeof defaultModel === 'string' && !probe.models.some((m) => m.provider === defaultProvider && m.id === defaultModel)) {
      problems.push(`${agent.settingsPath} names ${defaultProvider}/${defaultModel}, which Pi cannot use; it starts on ${probe.model.provider}/${probe.model.id}`)
    }
    if (probed !== undefined) lastRunError = undefined
    probed = { version, ...(probe?.model && { model: probe.model }), models: probe?.models ?? [], ...(problems.length > 0 && { problem: redact(joined(problems)) }) }
    publish()
    const line = describe(config)
    if (line !== lastLine) log((lastLine = line))
  }

  /** Probes again while Pi's files differ from the ones last probed. */
  async function refresh(): Promise<void> {
    if (pi === undefined) return
    for (let round = 0; round < 3 && probed?.version !== agent.version(); round++) {
      probing ??= probeOnce().finally(() => {
        probing = undefined
      })
      await probing
    }
  }

  let layers: Layers | undefined
  if (requested === 'pi') {
    config.agentDir = agent.path
    startProblem = piStartProblem(runtimeDir)
    if (startProblem === undefined) {
      try {
        layers = new Layers(main, join(dataDir, 'layers'))
        layers.sweep()
        startProblem = await layers.probe()
      } catch (error) {
        startProblem = `the chats' layers under ${join(dataDir, 'layers')} could not be prepared: ${message(error)}`
      }
    }
    if (startProblem === undefined) {
      try {
        runtime = await openRuntime({ dataDir: runtimeDir, bridge: { approval: askApproval, readRoots, ...(onAudit && { onAudit }) } })
      } catch (error) {
        startProblem = `the runtime at ${runtimeDir} did not open: ${message(error)}`
      }
    }
    if (runtime) {
      piSessions = new PiSessionStore({ path: databasePath })
      pi = createSessionPiProvider({
        runtime,
        sessions: piSessions,
        workspaceRoot: workspaces.root,
        stateRoot: join(dataDir, 'pi'),
        agentDir: agent.path,
        provider: { extensions: [], offline: piOffline },
        recordedRoot: (chatId) => runtime?.workspace.store.workspaceRoot(chatId),
        ...(layers && { layers }),
        skills: () => (existsSync(mainSkills) ? [mainSkills] : []),
        version: () => [agent.version(), ...startFiles.map(fileStamp)].join('|'),
        secrets: () => agent.secrets(),
        onOutcome: (error) => {
          lastRunError = error
          publish()
        },
      })
      await refresh()
    } else {
      publish()
      log(describe(config))
    }
  } else {
    log(describe(config))
  }

  const fake = requested === 'fake' ? createFakePiProvider({ delayMs: fakeDelayMs }) : undefined
  const session = pi
  const provider: SandboxProvider = fake ?? {
    async *run(input) {
      await refresh()
      if (session === undefined || config.status !== 'ready') {
        throw new SandboxRunError(`Pi ${config.status === 'unavailable' ? 'is unavailable' : 'has no model'}: ${config.error}`)
      }
      yield* session.run(input)
    },
    ...(session && {
      respond: (answer) => session.respond(answer),
      stop: (runId) => session.stop(runId),
      workspaceOf: (chatId, userId) => session.workspaceOf(chatId, userId),
      changes: (chatId, userId) => session.changes(chatId, userId),
      apply: (chatId, userId, request) => session.apply(chatId, userId, request),
      discard: (chatId, userId, request) => session.discard(chatId, userId, request),
    }),
  }

  function view(): SettingsView {
    let providers: SettingsView['providers'] = []
    let fileError: string | undefined
    try {
      providers = Object.entries(agent.models().providers).map(([id, entry]) => ({ id, key: entry.apiKey !== undefined }))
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
      agentDir: agent.path,
      ...(error !== undefined && { error }),
    }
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

  return {
    provider,
    config,
    get runtime() {
      return runtime
    },
    get pi() {
      return pi
    },
    settings: {
      config: async () => {
        await refresh()
        return config
      },
      view: async () => {
        await refresh()
        return view()
      },
      setKey: (id, body) =>
        change(() => {
          const provider = providerIdOf(id)
          agent.setApiKey(provider, apiKeyOf(body))
        }),
      removeProvider: (id) =>
        change(() => {
          const provider = providerIdOf(id)
          if (!agent.removeProvider(provider)) throw new SettingsInputError(`${agent.modelsPath} has no provider ${provider}.`)
        }),
      setModel: (body) =>
        change(async () => {
          await refresh()
          const model = modelOf(body, probed?.models ?? [])
          agent.setDefaultModel(model.provider, model.id)
        }),
    },
    async close() {
      await writes
      await probing?.catch(() => {})
      await pi?.close()
      await runtime?.close()
      piSessions?.close()
    },
  }
}
