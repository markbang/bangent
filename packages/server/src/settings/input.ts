/** A request the settings API refuses; its message never quotes a key. */
export class SettingsInputError extends Error {
  override name = 'SettingsInputError'
}

const providerPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const maxKeyLength = 4096
const keyPattern = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/
const modelPattern = /^[\x21-\x7E]{1,200}$/
const apiPattern = /^[a-z][a-z0-9-]{0,63}$/
const maxModels = 256

/** A `models.json` provider id the settings page may write: a Pi provider id, or a new one for a compatible endpoint. */
export function providerIdOf(raw: unknown): string {
  if (typeof raw !== 'string' || !providerPattern.test(raw)) throw new SettingsInputError(`The provider id must match ${providerPattern.source}.`)
  return raw
}

/** `{ "apiKey": string }`: a literal key, `$NAME` or `!command`, as Pi reads `apiKey`. */
export function apiKeyOf(body: Record<string, unknown>): string {
  const { apiKey } = body
  if (typeof apiKey !== 'string' || apiKey.length > maxKeyLength || !keyPattern.test(apiKey)) {
    throw new SettingsInputError(`"apiKey" must be 1 to ${maxKeyLength} printable characters, with no space at either end.`)
  }
  return apiKey
}

export type ProviderConfig = { apiKey?: string; baseUrl?: string; api?: string; models?: string[] }

/** The editable fields of one `models.json` provider entry; omitted fields stay as they are, an empty value clears the field. */
export function providerConfigOf(body: Record<string, unknown>): ProviderConfig {
  const config: ProviderConfig = {}
  const { apiKey, baseUrl, api, models } = body
  if (apiKey !== undefined && apiKey !== '') config.apiKey = apiKeyOf(body)
  if (baseUrl !== undefined) {
    if (typeof baseUrl !== 'string' || baseUrl.length > 2048) throw new SettingsInputError('"baseUrl" must be an http(s) URL up to 2048 characters.')
    const value = baseUrl.trim()
    if (value !== '') {
      let protocol: string
      try {
        protocol = new URL(value).protocol
      } catch {
        throw new SettingsInputError('"baseUrl" must be an http(s) URL.')
      }
      if (protocol !== 'http:' && protocol !== 'https:') throw new SettingsInputError('"baseUrl" must be an http(s) URL.')
    }
    config.baseUrl = value
  }
  if (api !== undefined) {
    if (typeof api !== 'string' || (api !== '' && !apiPattern.test(api))) {
      throw new SettingsInputError(`"api" must be empty or match ${apiPattern.source}.`)
    }
    config.api = api
  }
  if (models !== undefined) {
    if (!Array.isArray(models) || models.length > maxModels) throw new SettingsInputError(`"models" must be an array of up to ${maxModels} ids.`)
    const ids = models.map((id) => (typeof id === 'string' ? id.trim() : ''))
    if (ids.some((id) => !modelPattern.test(id))) throw new SettingsInputError(`Every model id must match ${modelPattern.source}.`)
    config.models = [...new Set(ids)]
  }
  return config
}

/** `{ "provider": string, "model": string }`, which must be one of `models`, the models Pi can use. */
export function modelOf(body: Record<string, unknown>, models: readonly { provider: string; id: string }[]): { provider: string; id: string } {
  const { provider, model } = body
  if (typeof provider !== 'string' || typeof model !== 'string' || !providerPattern.test(provider) || !modelPattern.test(model)) {
    throw new SettingsInputError('Send { "provider": string, "model": string }.')
  }
  if (!models.some((candidate) => candidate.provider === provider && candidate.id === model)) {
    throw new SettingsInputError(`Pi cannot use ${provider}/${model}; choose one of the models it lists.`)
  }
  return { provider, id: model }
}
