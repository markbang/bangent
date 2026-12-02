import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices, createBashToolDefinition, createCodemodeExtension, createMcpExtension, createToolSearchExtension, defineTool, hasTrustRequiringProjectResources, ProjectTrustStore, resolveModelScopeWithDiagnostics, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import type { AgentSessionRuntime, AgentSessionRuntimeDiagnostic, CreateAgentSessionRuntimeFactory, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { packageExtensionPaths } from './npm-extensions'
import { sandboxTools } from './sandbox-tools';
import type { CommandEnvironment, Sandbox } from './sandbox-tools';

/** An extension the host adds to every Pi, beside what Pi discovers; the stub model is one. */
export type HostExtension = { name: string; factory: ExtensionFactory }

export interface PiRuntimeOptions {
  cwd: string
  /** Pi's agent directory: the platform's configuration, extensions, skills, prompts and sessions. */
  agentDir: string
  /** The session file to open; a new session when absent. */
  sessionFile?: string
  extensions?: ReadonlyArray<HostExtension>
  /** The model every session runs on, as `--provider` and `--model` set it in the CLI; the stub model is one. */
  model?: { provider: string; id: string }
  /** Where Pi's tools act; absent, they act in this process, as the CLI's do (ADR 0019). */
  sandbox?: Sandbox
  commandEnv?: CommandEnvironment
}

/** The extensions the `pi` CLI builds in, loaded as it loads them (`pi docs/sdk.md` §Configuring a session). */
const builtIn = () => [
  { name: 'codemode', factory: createCodemodeExtension(), replaceable: true, builtin: true },
  { name: 'tool-search', factory: createToolSearchExtension(), replaceable: true, builtin: true },
  { name: 'mcp', factory: createMcpExtension(), replaceable: true, builtin: true },
]

/**
 * Whether Pi may load the project's own resources in `cwd`, decided as the CLI decides without a terminal to ask in: the saved
 * decision, else trusted when there is nothing to trust, else the `defaultProjectTrust` setting. bangent asks the owner before
 * it opens a session where none of these decides (`ProjectTrust`).
 */
export function projectTrusted(cwd: string, agentDir: string): boolean {
  const saved = new ProjectTrustStore(agentDir).get(cwd)
  if (saved === true || saved === false) {return saved}
  if (!hasTrustRequiringProjectResources(cwd)) {return true}
  return SettingsManager.create(cwd, agentDir, { projectTrusted: false }).getDefaultProjectTrust() === 'always'
}

/** Where Pi keeps the sessions of `cwd`: the `sessionDir` setting, else `<agentDir>/sessions/--<cwd>--`, as the CLI does. */
export function sessionDirOf(cwd: string, agentDir: string, settings: SettingsManager): string {
  const configured = settings.getSessionDir()
  if (configured) {return resolve(configured)}
  return join(resolve(agentDir), 'sessions', `--${resolve(cwd).replace(/^[/\\]/, '').replaceAll(/[/\\:]/g, '-')}--`)
}

export async function projectTranscripts(cwd: string, agentDir: string): Promise<Array<string>> {
  const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: projectTrusted(cwd, agentDir) })
  const files = await SessionManager.list(cwd, sessionDirOf(cwd, agentDir, settings))
  return files.filter(file => file.cwd === cwd).map(file => file.path)
}

/**
 * Pi's runtime for one session, composed as `pi` composes it in `main()`: the agent directory's settings, models, extensions,
 * skills, prompt templates and context files, the project's when trusted, the CLI's built-in extensions, and the default
 * tools. Fork, clone and new sessions go through the same factory, as they do in the CLI.
 */
export async function openPiRuntime({ cwd, agentDir, sessionFile, extensions = [], model, sandbox, commandEnv }: PiRuntimeOptions): Promise<AgentSessionRuntime> {
  const factories = [...builtIn(), ...extensions]
  const additionalExtensionPaths = packageExtensionPaths(agentDir)
  const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: projectTrusted(cwd, agentDir) })
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      modelRuntimeSignal: AbortSignal.timeout(15_000),
      resourceLoaderOptions: { extensionFactories: factories, additionalExtensionPaths },
    })
    const { modelRuntime, resourceLoader } = services
    const diagnostics: Array<AgentSessionRuntimeDiagnostic> = [
      ...services.diagnostics,
      ...resourceLoader.getExtensions().errors.map(({ path, error }) => ({ type: 'error' as const, message: `Failed to load extension "${path}": ${error}` })),
    ]
    const patterns = settingsManager.getEnabledModels()
    const scope = patterns && patterns.length > 0 ? await resolveModelScopeWithDiagnostics(patterns, modelRuntime, { signal: AbortSignal.timeout(15_000) }) : { scopedModels: [], diagnostics: [] }
    diagnostics.push(...scope.diagnostics)
    const scopedModels = scope.scopedModels.map(({ model, thinkingLevel }) => ({ model, ...(thinkingLevel !== undefined && { thinkingLevel }) }))
    const forced = model && modelRuntime.getModel(model.provider, model.id)
    if (model && !forced) {diagnostics.push({ type: 'error', message: `Model ${model.provider}/${model.id} not found` })}
    let initial: (typeof scopedModels)[number] | undefined = forced ? { model: forced } : undefined
    if (!initial && scopedModels.length > 0 && sessionManager.buildSessionContext().messages.length === 0) {
      const provider = settingsManager.getDefaultProvider()
      const id = settingsManager.getDefaultModel()
      initial = scopedModels.find(({ model }) => model.provider === provider && model.id === id) ?? scopedModels[0]
    }
    const commandPrefix = settingsManager.getShellCommandPrefix()
    const customTools = sandbox ? sandboxTools(sandbox, { cwd, commandPrefix, autoResizeImages: settingsManager.getImageAutoResize() })
      : commandEnv && [defineTool(createBashToolDefinition(cwd, { commandPrefix, shellPath: settingsManager.getShellPath(), spawnHook: ctx => ({ ...ctx, env: { ...ctx.env, ...commandEnv() } }) }))]
    const created = await createAgentSessionFromServices({
      services,
      sessionManager,
      ...(customTools && { customTools }),
      ...(sessionStartEvent && { sessionStartEvent }),
      ...(initial && { model: initial.model }),
      ...(initial?.thinkingLevel !== undefined && { thinkingLevel: initial.thinkingLevel }),
      ...(scopedModels.length > 0 && { scopedModels }),
    })
    if (created.modelFallbackMessage && created.session.model) {diagnostics.push({ type: 'warning', message: created.modelFallbackMessage })}
    return { ...created, services, diagnostics }
  }

  const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: projectTrusted(cwd, agentDir) })
  const sessionDir = sessionDirOf(cwd, agentDir, settings)
  const sessionManager = sessionFile ? SessionManager.open(sessionFile, sessionDir, existsSync(sessionFile) ? undefined : cwd) : SessionManager.create(cwd, sessionDir)
  return createAgentSessionRuntime(createRuntime, { cwd: sessionManager.getCwd(), agentDir, sessionManager })
}
