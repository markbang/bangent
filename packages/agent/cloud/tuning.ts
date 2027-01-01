import { modelKey } from '@bangent/protocol'
import type { ModelTuning, ModelTunings } from '@bangent/protocol'
import { clampThinkingLevel, getSupportedThinkingLevels, isModelType } from '@earendil-works/pi-ai'
import type { Api, Model, Provider, ThinkingLevelMap } from '@earendil-works/pi-ai'
import { MODEL_THINKING_LEVELS } from '@earendil-works/pi-ai/providers/model-schema'
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { DEFAULT_COMPACTION_POLICY } from '@earendil-works/pi-durable'

export function defaultThinking(model: Model<Api>, tuning?: ModelTuning) {
  const requested = MODEL_THINKING_LEVELS.find(level => level === tuning?.thinkingLevel)
  return clampThinkingLevel(model, requested ?? 'medium')
}

function tune(model: Model<Api>, tuning?: ModelTuning) {
  if (!tuning) {return model}
  const contextWindow = tuning.contextWindow ?? model.contextWindow
  const maxTokens = Math.min(tuning.maxTokens ?? model.maxTokens, contextWindow)
  const levels = tuning.thinkingLevels
  if (!levels) {return { ...model, contextWindow, maxTokens }}
  const thinkingLevelMap: ThinkingLevelMap = {}
  for (const level of MODEL_THINKING_LEVELS) {
    const mapped = model.thinkingLevelMap?.[level]
    if (!levels.includes(level)) {thinkingLevelMap[level] = null}
    else if (typeof mapped === 'string') {thinkingLevelMap[level] = mapped}
    else if (level === 'xhigh' || level === 'max') {
      // Pi's Gemini adapter accepts at most xhigh, also for budget-based models.
      thinkingLevelMap[level] = model.api === 'google-generative-ai' ? 'xhigh' : level
    }
  }
  // Native reasoners may need an explicit wire value (e.g. "none") even for off-only.
  const reasoning = model.reasoning || levels.some(level => level !== 'off')
  return { ...model, contextWindow, maxTokens, reasoning, thinkingLevelMap }
}

export function tunedProvider(provider: Provider, overrides?: ModelTunings): Provider {
  const all = (provider.getAllModels?.() ?? provider.getModels()).map(model =>
    isModelType(model, 'chat') ? tune(model, overrides?.[modelKey(model)]) : model)
  const chats = all.filter(model => isModelType(model, 'chat'))
  return {
    ...provider, getModels: () => chats, getAllModels: () => all,
    streamSimple(model, context, options) {
      // A Durable generation or compaction checkpoint can predate the current model revision.
      const requested = options?.reasoning ?? 'off'
      const level = getSupportedThinkingLevels(model).includes(requested) ? requested : defaultThinking(model, overrides?.[modelKey(model)])
      const reasoning = level === 'off' ? undefined : level
      let maxTokens = Math.min(model.maxTokens, options?.maxTokens ?? model.maxTokens)
      if (model.contextWindow < 32_768) {
        // Pi AI reserves a fixed 4096 tokens. Fit once with its estimator and a proportional
        // margin instead; zero disables only the adapter's second fit, never Durable's window.
        const room = model.contextWindow - estimateContextTokens(context).tokens - Math.ceil(model.contextWindow / 8)
        maxTokens = Math.min(maxTokens, Math.max(1, room))
        model = { ...model, contextWindow: 0, maxTokens }
      }
      return provider.streamSimple(model, context, { ...options, reasoning, maxTokens })
    },
  }
}

export function compactionSettings(models: ReadonlyArray<Model<Api>>) {
  const { reserveTokens, keepRecentTokens, backgroundTokens } = DEFAULT_COMPACTION_POLICY
  const modelOverrides = Object.fromEntries(models.flatMap(model => {
    const quarter = Math.floor(model.contextWindow / 4)
    if (quarter >= Math.max(reserveTokens, keepRecentTokens, backgroundTokens)) {return []}
    return [[modelKey(model), {
      reserveTokens: Math.min(quarter, reserveTokens), keepRecentTokens: Math.min(quarter, keepRecentTokens),
      backgroundTokens: Math.min(quarter, backgroundTokens),
    }]]
  }))
  return { compaction: { modelOverrides } }
}
