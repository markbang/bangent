import { createModels, getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { googleProvider } from '@earendil-works/pi-ai/providers/google'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { modelKey } from '@bangent/protocol'
import type { CatalogModel, ModelTunings } from '@bangent/protocol'
import type { Models, Provider } from '@earendil-works/pi-ai'
import type { Computer, CustomProvider, Settings } from './contracts'
import { customProvider } from './custom-provider'
import { compactionSettings, defaultThinking, tunedProvider } from './tuning'

const builtins = [openaiProvider(), anthropicProvider(), googleProvider()]
const known = new Map(builtins.flatMap(provider => provider.getModels().map(model => [model.id, model] as const)))
const reserved = new Set(['fake', ...builtins.map(provider => provider.id)])

function testProvider() {
  const fake = fauxProvider({ provider: 'fake', models: [{ id: 'fake', reasoning: true, input: ['text', 'image'] }] })
  const respond: FauxResponseFactory = ({ messages }) => {
    fake.appendResponses([respond])
    const last = messages.findLast(message => message.role !== 'system')
    const text = last && 'content' in last ? last.content : ''
    const value = typeof text === 'string' ? text : text.map(block => block.type === 'text' ? block.text : `[${block.type}]`).join('')
    if (last?.role === 'user') {
      const tool = /^tool:(\w+) (\{.*\})$/s.exec(value)
      if (tool) {
        const args: unknown = JSON.parse(tool[2])
        if (args && typeof args === 'object') {return fauxAssistantMessage(fauxToolCall(tool[1], { ...args }), { stopReason: 'toolUse' })}
      }
    }
    return fauxAssistantMessage(`Fake: ${value}`)
  }
  fake.setResponses([respond])
  return fake.provider
}

export function providers(env: Settings, custom: Array<CustomProvider> = [], overrides?: ModelTunings) {
  const keys = new Map([['OPENAI_API_KEY', env.OPENAI_API_KEY], ['ANTHROPIC_API_KEY', env.ANTHROPIC_API_KEY], ['GEMINI_API_KEY', env.GEMINI_API_KEY]])
  const models = createModels({ authContext: { env: async name => keys.get(name), fileExists: async () => false } })
  const add = (provider: Provider) => models.setProvider(tunedProvider(provider, overrides))
  if (env.BANGENT_PROVIDER === 'fake') {add(testProvider())}
  else {
    if (env.OPENAI_API_KEY) {add(openaiProvider())}
    if (env.ANTHROPIC_API_KEY) {add(anthropicProvider())}
    if (env.GEMINI_API_KEY) {add(googleProvider())}
  }
  for (const item of custom) {
    if (!reserved.has(item.id)) {add(customProvider(item, known))}
  }
  return models
}

function describe(models: Models, overrides?: ModelTunings) {
  return models.getModels().map(model => ({
    provider: model.provider, id: model.id, name: model.name, contextWindow: model.contextWindow, maxTokens: model.maxTokens,
    ...(!reserved.has(model.provider) && { providerName: models.getProvider(model.provider)?.name }),
    thinkingLevels: getSupportedThinkingLevels(model), thinkingLevel: defaultThinking(model, overrides?.[modelKey(model)]),
  } satisfies CatalogModel))
}

export function catalog(env: Settings, custom?: Array<CustomProvider>, overrides?: ModelTunings) {
  return describe(providers(env, custom, overrides), overrides)
}

export async function probeProvider(provider: CustomProvider, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || !provider.models.length) {return false}
  try {
    const models = providers({}, [provider])
    const model = models.getModel(provider.id, provider.models[0])
    if (!model) {return false}
    const response = await models.completeSimple(model, {
      messages: [{ role: 'user', content: 'Reply OK.', timestamp: Date.now() }],
    }, { signal, cacheRetention: 'none', maxTokens: 32 })
    return !signal.aborted && (response.stopReason === 'stop' || response.stopReason === 'length')
  } catch {return false}
}

function registry(env: Settings, custom?: Array<CustomProvider>, overrides?: ModelTunings) {
  const models = providers(env, custom, overrides)
  return { models, choices: describe(models, overrides), settings: compactionSettings(models.getModels()) }
}

export class RuntimeModels {
  active
  private revision?: string
  private next?: ReturnType<typeof registry>

  constructor(private env: Settings) {
    this.active = registry(env)
  }

  get choices() {return (this.next ?? this.active).choices}
  get changing() {return !!this.next}

  async refresh(computer: Computer, revision: string | undefined, busy: boolean) {
    if (this.revision !== revision) {
      // On an RPC failure drop stale credentials, keep history readable and retry on next access.
      const snapshot = revision === undefined ? undefined : await computer.customProviders?.().catch(() => undefined)
      this.next = registry(this.env, snapshot?.providers, snapshot?.overrides)
      this.revision = snapshot?.revision
    }
    // Keep one provider and compaction policy for the entire run, including tool rounds.
    if (busy || !this.next) {return false}
    this.active = this.next
    this.next = undefined
    return true
  }
}
