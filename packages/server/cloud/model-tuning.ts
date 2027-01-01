import { ApiError } from '@bangent/internal/http'
import { contextWindowLimits, modelKey, modelThinkingLevels } from '@bangent/protocol'
import type { CatalogModel, JsonObject, JsonValue, ModelTuning, ModelTunings } from '@bangent/protocol'

const invalid = (message: string) => new ApiError(400, 'invalid-settings', message)
const object = (input: JsonValue): input is JsonObject => input !== null && typeof input === 'object' && !Array.isArray(input)
const fields = new Set(['contextWindow', 'maxTokens', 'thinkingLevels', 'thinkingLevel'])

function tuning(input: JsonValue, model: CatalogModel): ModelTuning {
  if (!object(input) || Object.keys(input).some((key) => !fields.has(key))) {
    throw invalid('Use only contextWindow, maxTokens, thinkingLevels and thinkingLevel.')
  }
  const { contextWindow, maxTokens, thinkingLevels, thinkingLevel } = input
  const result: ModelTuning = {}
  const { min, max } = contextWindowLimits
  if (contextWindow !== undefined) {
    if (typeof contextWindow !== 'number' || !Number.isInteger(contextWindow) || contextWindow < min || contextWindow > max) {
      throw invalid(`Set the context window to a whole number between ${min} and ${max}.`)
    }
    result.contextWindow = contextWindow
  }
  if (maxTokens !== undefined) {
    if (
      typeof maxTokens !== 'number' ||
      !Number.isInteger(maxTokens) ||
      maxTokens < 1 ||
      maxTokens > (result.contextWindow ?? model.contextWindow ?? max)
    ) {
      throw invalid('Set a positive output limit no larger than the context window.')
    }
    result.maxTokens = maxTokens
  }
  if (thinkingLevels !== undefined) {
    if (!Array.isArray(thinkingLevels) || !thinkingLevels.length || thinkingLevels.length > modelThinkingLevels.length) {
      throw invalid('Choose one or more supported thinking levels.')
    }
    const levels = modelThinkingLevels.filter((level) => thinkingLevels.includes(level))
    if (levels.length !== thinkingLevels.length) {
      throw invalid('Use unique, valid thinking levels.')
    }
    result.thinkingLevels = levels
  }
  if (thinkingLevel !== undefined) {
    if (typeof thinkingLevel !== 'string' || !(result.thinkingLevels ?? model.thinkingLevels)?.includes(thinkingLevel)) {
      throw invalid('Choose a default from the enabled thinking levels.')
    }
    result.thinkingLevel = thinkingLevel
  }
  return result
}

export function parseTunings(input: JsonValue, models: Array<CatalogModel>): ModelTunings {
  if (!object(input)) {
    throw invalid('Provide model overrides by provider/model ID.')
  }
  const byKey = new Map(models.map((model) => [modelKey(model), model]))
  const result: ModelTunings = {}
  for (const [key, value] of Object.entries(input)) {
    const model = byKey.get(key)
    if (!model) {
      throw invalid('Choose a configured model.')
    }
    const item = tuning(value, model)
    if (Object.keys(item).length) {
      result[key] = item
    }
  }
  return result
}
