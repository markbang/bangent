import { createModels, getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { googleProvider } from '@earendil-works/pi-ai/providers/google'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import type { CatalogModel } from '@bangent/protocol'
import type { Models } from '@earendil-works/pi-ai'
import type { Computer, CustomProvider, Settings } from './contracts'
import { customProvider } from './custom-provider'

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

export function providers(env: Settings, custom: Array<CustomProvider> = []) {
  const keys = new Map([['OPENAI_API_KEY', env.OPENAI_API_KEY], ['ANTHROPIC_API_KEY', env.ANTHROPIC_API_KEY], ['GEMINI_API_KEY', env.GEMINI_API_KEY]])
  const models = createModels({ authContext: { env: async name => keys.get(name), fileExists: async () => false } })
  if (env.BANGENT_PROVIDER === 'fake') {models.setProvider(testProvider())}
  else {
    if (env.OPENAI_API_KEY) {models.setProvider(openaiProvider())}
    if (env.ANTHROPIC_API_KEY) {models.setProvider(anthropicProvider())}
    if (env.GEMINI_API_KEY) {models.setProvider(googleProvider())}
  }
  for (const item of custom) {
    if (!reserved.has(item.id)) {models.setProvider(customProvider(item, known))}
  }
  return models
}

function describe(models: Models) {
  return models.getModels().map(model => ({
    provider: model.provider, id: model.id, name: model.name, contextWindow: model.contextWindow,
    ...(!reserved.has(model.provider) && { providerName: models.getProvider(model.provider)?.name }),
    thinkingLevels: getSupportedThinkingLevels(model),
  } satisfies CatalogModel))
}

export function catalog(env: Settings, custom?: Array<CustomProvider>) {
  return describe(providers(env, custom))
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

export class RuntimeModels {
  readonly active
  choices
  private revision?: string
  private next?: Models

  constructor(private env: Settings) {
    this.active = providers(env)
    this.choices = describe(this.active)
  }

  get changing() {return !!this.next}

  async refresh(computer: Computer, revision: string | undefined, busy: boolean) {
    if (this.revision !== revision) {
      // On an RPC failure drop stale credentials, keep history readable and retry on next access.
      const snapshot = revision === undefined ? undefined : await computer.customProviders?.().catch(() => undefined)
      this.next = providers(this.env, snapshot?.providers)
      this.choices = describe(this.next)
      this.revision = snapshot?.revision
    }
    // Pi retains the registry and looks up the model again after every tool call.
    if (!busy && this.next) {
      this.active.clearProviders()
      for (const provider of this.next.getProviders()) {this.active.setProvider(provider)}
      this.next = undefined
    }
  }
}
