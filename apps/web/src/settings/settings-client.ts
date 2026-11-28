import type { ModelRef } from '@bangent/sdk'
import { api } from '../api'

export type { ModelRef, SettingsView } from '@bangent/sdk'

export const getSettings = () => api.settings.get()

export const saveKey = (provider: string, apiKey: string) => api.settings.saveKey(provider, apiKey)

export const removeProvider = (provider: string) => api.settings.removeProvider(provider)

export const saveModel = (model: ModelRef) => api.settings.saveModel(model)
