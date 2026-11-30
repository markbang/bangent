import type { ModelRef } from '@bangent/sdk'
import { api } from '../api'

export type { ModelRef, SettingsView } from '@bangent/sdk'

export const getSettings = () => api.settings.get()

export const saveProvider = api.settings.saveProvider

export const removeProvider = (provider: string) => api.settings.removeProvider(provider)

export const saveModel = (model: ModelRef) => api.settings.saveModel(model)

export const saveModelOverrides = api.settings.saveModelOverrides
