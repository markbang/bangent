import { apiFetch } from '../api-fetch'

export type AuthFormId = 'api-key' | 'subscription-token'

export type ProviderOption = { id: string; label: string; auth: { id: AuthFormId; label: string }[]; models: string[] }

export type SettingsView = {
  provider: string
  model: string | null
  auth: AuthFormId | null
  configured: boolean
  source: 'settings' | 'environment' | 'none'
  error?: string
}

export type SettingsSave = { provider: string; model?: string; auth?: AuthFormId; credential?: string }

export class SettingsApiError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init)
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new SettingsApiError(body?.error?.message ?? `${init?.method ?? 'GET'} ${path} failed with ${response.status}.`)
  }
  return (await response.json()) as T
}

export async function listProviders(): Promise<ProviderOption[]> {
  return (await request<{ providers: ProviderOption[] }>('/api/providers')).providers
}

export const getSettings = () => request<SettingsView>('/api/settings')

export const saveSettings = (body: SettingsSave) =>
  request<SettingsView>('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

export const removeCredential = () => request<SettingsView>('/api/settings/credential', { method: 'DELETE' })
