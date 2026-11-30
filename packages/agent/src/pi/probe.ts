import type { CatalogModel, ModelRef } from '@bangent/protocol'
import { createAgentSessionFromServices, createAgentSessionServices, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import type { HostExtension } from './runtime'

/** What Pi makes of its agent directory: the model a new session starts on, the models it can use, and its own warnings. */
export type PiProbe = { model?: ModelRef; models: Array<CatalogModel>; warnings: Array<string> }

/** Pi names a session with no model `unknown/unknown`. */
const known = (model: { provider: string; id: string } | undefined): ModelRef | undefined =>
  model && model.provider !== 'unknown' && model.provider !== '' && model.id !== '' ? { provider: model.provider, id: model.id } : undefined

/** A model as the composer lists it: its name when that is not its id, and the context window Pi gives it. */
export function catalogModel({ provider, id, name, contextWindow }: { provider: string; id: string; name?: string; contextWindow?: number }): CatalogModel {
  return {
    provider,
    id,
    ...(name !== undefined && name.trim() !== '' && name !== id && { name }),
    ...(contextWindow !== undefined && Number.isSafeInteger(contextWindow) && contextWindow > 0 && { contextWindow }),
  }
}

/**
 * Pi on the agent directory alone, in `cwd`: its extensions (which may register providers) but no tools, skills, prompts,
 * project resources or session. Answers what a new session would start on and what it could switch to.
 */
export async function probePi({ cwd, agentDir, extensions = [], model }: { cwd: string; agentDir: string; extensions?: ReadonlyArray<HostExtension>; model?: ModelRef }): Promise<PiProbe> {
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: false }),
    modelRuntimeSignal: AbortSignal.timeout(15_000),
    resourceLoaderOptions: { extensionFactories: [...extensions], noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true },
  })
  const { modelRuntime } = services
  const forced = model && modelRuntime.getModel(model.provider, model.id)
  const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(cwd), noTools: 'all', ...(forced && { model: forced }) })
  try {
    const models = modelRuntime.getAvailableSnapshot().map(catalogModel)
    const error = modelRuntime.getError()
    const model = known(session.model)
    return {
      ...(model && { model }),
      models,
      warnings: error ? [`models.json: ${error.replaceAll(/\s+/g, ' ').trim()}`] : [],
    }
  } finally {
    session.dispose()
  }
}
