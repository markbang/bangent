import type { CatalogModel } from '@bangent/protocol'
import { clampThinkingLevel, getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { SettingsManager } from '@earendil-works/pi-coding-agent'

/** Pi's own fallback for a model with no saved level and no default, as `createAgentSession` resolves it. */
const fallback = 'medium'

/**
 * The thinking level a new session of `model` starts at: its saved level, else the default, else Pi's own fallback, clamped to
 * what the model offers. The same chain `createAgentSession` runs, so a new chat shows the level it will run at.
 */
export function startThinking(settings: SettingsManager, model: Model<Api>): string {
  return clampThinkingLevel(model, settings.getModelThinkingLevel(model.provider, model.id) ?? settings.getDefaultThinkingLevel() ?? fallback)
}

/** A model as the composer lists it: its name when that is not its id, the context window Pi gives it, and its thinking levels. */
export function catalogModel(model: Model<Api>, settings: SettingsManager): CatalogModel {
  const { provider, id } = model
  return {
    provider,
    id,
    ...(model.name !== undefined && model.name.trim() !== '' && model.name !== id && { name: model.name }),
    ...(model.contextWindow !== undefined && Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0 && { contextWindow: model.contextWindow }),
    thinkingLevels: getSupportedThinkingLevels(model),
    thinkingLevel: startThinking(settings, model),
  }
}
