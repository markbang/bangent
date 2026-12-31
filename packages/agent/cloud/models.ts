import { createModels, getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { googleProvider } from '@earendil-works/pi-ai/providers/google'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import type { CatalogModel } from '@bangent/protocol'
import type { Settings } from './contracts'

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

export function providers(env: Settings) {
  const keys = new Map([['OPENAI_API_KEY', env.OPENAI_API_KEY], ['ANTHROPIC_API_KEY', env.ANTHROPIC_API_KEY], ['GEMINI_API_KEY', env.GEMINI_API_KEY]])
  const models = createModels({ authContext: { env: async name => keys.get(name), fileExists: async () => false } })
  if (env.BANGENT_PROVIDER === 'fake') {models.setProvider(testProvider())}
  else {
    if (env.OPENAI_API_KEY) {models.setProvider(openaiProvider())}
    if (env.ANTHROPIC_API_KEY) {models.setProvider(anthropicProvider())}
    if (env.GEMINI_API_KEY) {models.setProvider(googleProvider())}
  }
  return models
}

export function catalog(env: Settings) {
  return providers(env).getModels().map(model => ({
    provider: model.provider, id: model.id, name: model.name, contextWindow: model.contextWindow,
    thinkingLevels: getSupportedThinkingLevels(model),
  } satisfies CatalogModel))
}
