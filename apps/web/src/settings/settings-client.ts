import type { ModelRef, ProviderBody, SettingsView } from '@bangent/sdk'
import { api } from '../api'
import { cached, forget, peek, remember } from '../request-cache'

export type { ModelRef, SettingsView } from '@bangent/sdk'

const key = 'settings'

export const getSettings = () => cached(key, () => api.settings.get(), 30_000)

/** The last loaded view, so a remount paints before the request settles. */
export const cachedSettings = () => peek<SettingsView>(key)

/** A write answers with the new view, so the cache never needs another read. */
const store = (change: Promise<SettingsView>) =>
  change.then((view) => {
    remember(key, view)
    forget('session:')
    return view
  })

export const saveProvider = (provider: string, body: ProviderBody) => store(api.settings.saveProvider(provider, body))

export const removeProvider = (provider: string) => store(api.settings.removeProvider(provider))

export const saveModel = (model: ModelRef) => store(api.settings.saveModel(model))

export const saveModelOverrides = (modelOverrides: SettingsView['modelOverrides']) => store(api.settings.saveModelOverrides(modelOverrides))
