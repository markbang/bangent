import { type AuthFormId, catalogue, catalogueEntry, fakeProviderId } from './catalogue'
import type { Settings } from './store'

/** A request the settings API refuses; its message never quotes a credential. */
export class SettingsInputError extends Error {
  override name = 'SettingsInputError'
}

const maxCredentialLength = 4096
const credentialPattern = /^[\x21-\x7E]+$/

export type SettingsInput = { provider: string; model?: string; auth?: AuthFormId; credential?: string }

/**
 * The settings after a save of `{ provider, model?, auth?, credential? }`. A credential is kept for its provider; without
 * one the provider's saved credential, if any, stays. The model defaults to the provider's first.
 */
export function nextSettings(current: Settings | undefined, body: Record<string, unknown>): Settings {
  const { provider, model, auth, credential } = body
  const ids = catalogue.map((entry) => entry.id)
  const entry = typeof provider === 'string' ? catalogueEntry(provider) : undefined
  if (!entry) throw new SettingsInputError(`"provider" must be one of ${ids.join(', ')}.`)
  const credentials = { ...current?.credentials }
  if (entry.id === fakeProviderId) {
    if (model !== undefined) throw new SettingsInputError('The fake provider has no models; send no "model".')
    if (credential !== undefined && credential !== '') throw new SettingsInputError('The fake provider takes no credential.')
    return { provider: entry.id, credentials }
  }
  if (model !== undefined && (typeof model !== 'string' || !entry.models.includes(model))) {
    throw new SettingsInputError(`"model" must be one of ${entry.models.join(', ')} for ${entry.label}.`)
  }
  if (credential !== undefined && typeof credential !== 'string') throw new SettingsInputError('"credential" must be a string.')
  if (credential !== undefined && credential !== '') {
    if (credential.length > maxCredentialLength || !credentialPattern.test(credential)) {
      throw new SettingsInputError(`"credential" must be at most ${maxCredentialLength} printable characters with no spaces.`)
    }
    const forms = entry.auth.map((form) => form.id)
    const form = auth === undefined && forms.length === 1 ? forms[0] : forms.find((id) => id === auth)
    if (form === undefined) throw new SettingsInputError(`"auth" must be one of ${forms.join(', ')} for ${entry.label}.`)
    credentials[entry.id] = { auth: form, value: credential }
  }
  return { provider: entry.id, model: typeof model === 'string' ? model : (entry.models[0] as string), credentials }
}

/** The settings without the given provider's credential. */
export function withoutCredential(current: Settings, provider: string): Settings {
  const { [provider]: _removed, ...credentials } = current.credentials
  return { ...current, credentials }
}
