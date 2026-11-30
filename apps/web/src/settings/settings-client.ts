import type { ModelRef } from '@bangent/sdk'
import { api } from '../api'

export type { ModelRef, SettingsView } from '@bangent/sdk'

export const getSettings = () => api.settings.get()

export const saveProvider = (provider: string, body: { apiKey?: string; baseUrl?: string; api?: string; models?: string[] }) => api.settings.saveProvider(provider, body)

export const removeProvider = (provider: string) => api.settings.removeProvider(provider)

export const saveModel = (model: ModelRef) => api.settings.saveModel(model)
