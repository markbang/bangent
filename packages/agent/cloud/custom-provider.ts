import { createProvider, lazyStream } from '@earendil-works/pi-ai'
import type { Api, AssistantMessage, AssistantMessageEventStream, FetchFunction, Model, ProviderStreams } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import type { CustomProvider } from './contracts'

const adapters = {
  'openai-responses': openAIResponsesApi,
  'openai-completions': openAICompletionsApi,
  'anthropic-messages': anthropicMessagesApi,
  'google-generative-ai': googleGenerativeAIApi,
}

// Only the final HTTPS transport sees credentials. SDK-generated URLs, including Gemini's,
// can never contain the real key. Never pass upstream HTTP error bodies to the SDK.
function transport(provider: CustomProvider): FetchFunction {
  const send = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const base = new URL(provider.baseUrl)
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
        url.origin !== base.origin || !url.pathname.startsWith(`${base.pathname.replace(/\/$/, '')}/`) || request.method !== 'POST') {
      throw new Error('Invalid provider endpoint')
    }
    if (provider.api === 'anthropic-messages') {url.pathname = url.pathname.replace(/\/v1\/messages$/, '/messages')}
    url.searchParams.delete('key')
    const headers = new Headers(request.headers)
    for (const [key, value] of Object.entries(provider.headers)) {headers.set(key, value)}
    headers.delete('host')
    if (provider.api === 'google-generative-ai') {headers.set('x-goog-api-key', provider.apiKey)}
    else if (provider.api === 'anthropic-messages') {
      headers.set('x-api-key', provider.apiKey)
      headers.set('anthropic-version', '2023-06-01')
    } else {headers.set('authorization', `Bearer ${provider.apiKey}`)}
    const response = await fetch(url, { method: 'POST', body: request.body, headers, signal: request.signal, redirect: 'error' })
    if (response.ok) {return response}
    await response.body?.cancel()
    return Response.json({ error: { message: 'Provider request failed' } }, { status: response.status })
  }
  return Object.assign(send, { preconnect: fetch.preconnect })
}

// Pi mutates the same partial on failure. Detach it before Durable can checkpoint it.
function clean(message: AssistantMessage) {
  const { errorMessage: _error, rawStopReason: _reason, diagnostics: _diagnostics, ...safe } = message
  return safe
}
async function* safeEvents(stream: AssistantMessageEventStream) {
  for await (const event of stream) {
    if (event.type === 'error') {throw new Error('Provider request failed')}
    if (event.type === 'done') {yield { ...event, message: clean(event.message) }}
    else {yield { ...event, partial: clean(event.partial) }}
  }
}

function streams(provider: CustomProvider): ProviderStreams {
  const adapter = adapters[provider.api]()
  const defaults = { fetch: transport(provider), apiKey: 'sk-injected-at-transport', maxRetries: 0, transport: 'sse' as const }
  const wrap = (method: 'stream' | 'streamSimple'): ProviderStreams['streamSimple'] => (model, context, options) =>
    lazyStream(model, async () => safeEvents(adapter[method]({ ...model, baseUrl: provider.baseUrl }, context, { ...options, ...defaults })), undefined, options?.signal)
  return { stream: wrap('stream'), streamSimple: wrap('streamSimple') }
}

export function customProvider(provider: CustomProvider, known: ReadonlyMap<string, Model<Api>>) {
  const { api, id, name } = provider
  const models = provider.models.map((modelId): Model<Api> => {
    const original = known.get(modelId)
    return {
      name: modelId, reasoning: false, input: ['text'], contextWindow: 128_000, maxTokens: 8192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ...original,
      id: modelId, api, provider: id, baseUrl: '', headers: undefined, compat: original?.api === api ? original.compat : undefined,
    }
  })
  return createProvider({ id, name, models, api: streams(provider), auth: { apiKey: { name, resolve: async () => ({ auth: {} }) } } })
}
