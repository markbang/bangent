/** A request the settings API refuses; its message never quotes a key. */
export class SettingsInputError extends Error {
  override name = 'SettingsInputError'
}

const providerPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const maxKeyLength = 4096
const keyPattern = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/
const modelPattern = /^[\x21-\x7E]{1,200}$/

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

export type ProviderEdit = { apiKey?: string; config?: Record<string, unknown> }

/** `{ "apiKey"?: string, "config"?: object }`: the key field is separate; `config` is Pi's provider entry without it. */
export function providerEditOf(body: Record<string, unknown>): ProviderEdit {
  const edit: ProviderEdit = {}
  const { apiKey, config } = body
  if (apiKey !== undefined && apiKey !== '') edit.apiKey = apiKeyOf(body)
  if (config !== undefined) {
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new SettingsInputError('"config" must be a JSON object.')
    if (Object.hasOwn(config, 'apiKey')) throw new SettingsInputError('Set the key in the API key field, not inside the provider JSON.')
    edit.config = config as Record<string, unknown>
  }
  return edit
}

/** `{ "modelOverrides": object }`: Pi's top-level model overrides, written as given. */
export function modelOverridesOf(body: Record<string, unknown>): Record<string, unknown> {
  const { modelOverrides } = body
  if (modelOverrides === null || typeof modelOverrides !== 'object' || Array.isArray(modelOverrides)) {
    throw new SettingsInputError('"modelOverrides" must be a JSON object.')
  }
  return modelOverrides as Record<string, unknown>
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
