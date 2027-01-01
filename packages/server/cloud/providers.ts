import { ApiError, assertNoQuery, readBodyWithLimit, readJson } from '@bangent/internal/http'
import { isProviderApi, paths, providerBase, validProviderHeader, validProviderModel } from '@bangent/protocol'
import type { JsonObject, JsonValue, SettingsView } from '@bangent/protocol'
import type { Context, Hono } from 'hono'
import type { AuthEnv } from '../src/auth/http'
import type { CustomProvider, Probe } from './env'
import type { ProviderStore } from './provider-store'

const invalid = (message: string) => new ApiError(400, 'invalid-settings', message)
const object = (value: JsonValue): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)
const array = (value: JsonValue): value is ReadonlyArray<JsonValue> => Array.isArray(value)
const credential = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && /^[\u0020-\u007e]{1,4096}$/.test(value)

async function draft(store: ProviderStore, body: JsonObject, discovery = false): Promise<CustomProvider> {
  const { id, api, models, headers } = body
  const baseUrl = typeof body.baseUrl === 'string' && providerBase(body.baseUrl)
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!baseUrl || !name || name.length > 80 || /[\p{Cc}]/u.test(name) || !isProviderApi(api)) {
    throw invalid('Enter a provider name, an API protocol and a valid HTTPS base URL.')
  }
  if (
    !Array.isArray(models) ||
    (!discovery && !models.length) ||
    models.length > 256 ||
    !models.every(validProviderModel) ||
    new Set(models).size !== models.length
  ) {
    throw invalid('Specify up to 256 unique model IDs.')
  }
  if (
    !array(headers) ||
    headers.length > 12 ||
    (id !== undefined && typeof id !== 'string') ||
    (id === undefined && body.revision !== undefined)
  ) {
    throw invalid('Invalid provider or request headers.')
  }
  const stored = id === undefined ? undefined : await store.previous(id, body.revision)
  // An edit cannot redirect an existing credential to a different host, path, protocol or header.
  const reuse = stored?.baseUrl === baseUrl && stored.api === api ? stored : undefined
  const apiKey = body.apiKey === undefined ? reuse?.apiKey : body.apiKey
  if (!credential(apiKey)) {
    throw invalid('Enter an API key for this endpoint.')
  }
  const extra = new Map<string, string>()
  for (const entry of headers) {
    if (!object(entry) || typeof entry.name !== 'string' || !validProviderHeader(entry.name)) {
      throw invalid('Use a valid custom header name.')
    }
    const key = entry.name.toLowerCase()
    const value = entry.value === undefined ? reuse?.headers[key] : entry.value
    if (extra.has(key) || !credential(value)) {
      throw invalid('Use unique header names and enter values for this endpoint.')
    }
    extra.set(key, value.trim())
  }
  return {
    id: stored?.id ?? `custom-${crypto.randomUUID()}`,
    name,
    baseUrl,
    api,
    apiKey: apiKey.trim(),
    models,
    headers: Object.fromEntries(extra),
  }
}

async function discover(provider: CustomProvider, signal: AbortSignal) {
  const { api, apiKey, baseUrl } = provider
  const headers = new Headers(provider.headers)
  if (api === 'anthropic-messages') {
    headers.set('x-api-key', apiKey)
    headers.set('anthropic-version', '2023-06-01')
  } else if (api === 'google-generative-ai') {
    headers.set('x-goog-api-key', apiKey)
  } else {
    headers.set('authorization', `Bearer ${apiKey}`)
  }
  const found = new Set<string>()
  const url = new URL(`${baseUrl}/models`)
  if (api === 'google-generative-ai') {
    url.searchParams.set('pageSize', '100')
  }
  if (api === 'anthropic-messages') {
    url.searchParams.set('limit', '100')
  }
  const secrets = [apiKey, ...Object.values(provider.headers)]
  try {
    for (let page = 0; page < 10; page++) {
      const response = await fetch(url, { headers, signal, redirect: 'error' })
      if (!response.ok) {
        await response.body?.cancel()
        break
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The external JSON is narrowed below before any part is used.
      const data = JSON.parse(new TextDecoder().decode(await readBodyWithLimit(response, 2 * 1024 * 1024))) as JsonValue
      if (!object(data)) {
        break
      }
      const items: JsonValue = data.data ?? data.models
      if (!array(items)) {
        break
      }
      for (const item of items) {
        if (!object(item)) {
          continue
        }
        if (Array.isArray(item.supportedGenerationMethods) && !item.supportedGenerationMethods.includes('generateContent')) {
          continue
        }
        const model =
          api === 'google-generative-ai' && typeof item.name === 'string' ? item.name.replace(/^models\//, '') : item.id
        if (
          validProviderModel(model) &&
          !secrets.some((value) => value === model || (value.length >= 8 && model.includes(value)))
        ) {
          found.add(model)
        }
        if (found.size >= 2048) {
          return [...found]
        }
      }
      const token =
        api === 'google-generative-ai'
          ? data.nextPageToken
          : api === 'anthropic-messages' && data.has_more === true
            ? data.last_id
            : undefined
      if (typeof token !== 'string' || !token || token.length > 2048 || secrets.includes(token)) {
        break
      }
      url.searchParams.set(api === 'google-generative-ai' ? 'pageToken' : 'after_id', token)
    }
  } catch {
    /* Nonstandard endpoints may still work with manual model IDs. */
  }
  if (!found.size) {
    throw new ApiError(502, 'unavailable', 'Cannot list models. Check the endpoint and key, or enter model IDs manually.')
  }
  return [...found]
}

function input(c: Context<AuthEnv>) {
  assertNoQuery(c)
  return readJson(c, 'Provider configuration', 'invalid-settings', 128 * 1024)
}

export function providerRoutes(app: Hono<AuthEnv>, store: ProviderStore, probe: Probe, view: () => SettingsView) {
  app.post(paths.discoverModels, async (c) => {
    const provider = await draft(store, await input(c), true)
    return c.json({ models: await discover(provider, AbortSignal.timeout(15_000)) })
  })
  app.post(paths.testProvider, async (c) => {
    const provider = await draft(store, await input(c))
    const ok = await probe(provider, AbortSignal.timeout(30_000)).catch(() => false)
    if (!ok) {
      throw new ApiError(502, 'unavailable', 'Connection failed. Check the protocol, endpoint, key and model ID.')
    }
    return c.json({ ok: true })
  })
  const entry = '/api/settings/providers/:provider'
  async function save(c: Context<AuthEnv>, id?: string) {
    const body = await input(c)
    if (body.id !== id) {
      throw invalid('Provider ID does not match.')
    }
    await store.save(await draft(store, body), body.revision)
    return c.json(view())
  }
  app.post(paths.settingsProviders, (c) => save(c))
  app.put(entry, (c) => save(c, c.req.param('provider')))
  app.delete(entry, (c) => {
    assertNoQuery(c)
    store.remove(c.req.param('provider'), c.req.header('if-match'))
    return c.json(view())
  })
}
