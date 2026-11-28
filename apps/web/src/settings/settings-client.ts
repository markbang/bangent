import { apiFetch } from '../api-fetch'

export type ModelRef = { provider: string; id: string }

/** `GET /api/settings`: what Pi makes of its agent directory. Never a key. */
export type SettingsView = {
  provider: 'fake' | 'pi'
  status: 'ready' | 'needs-setup' | 'unavailable'
  model: string | null
  providers: { id: string; key: boolean }[]
  models: ModelRef[]
  agentDir: string
  error?: string
}

export class SettingsApiError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init)
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new SettingsApiError(body?.error?.message ?? `${init?.method ?? 'GET'} ${path} failed with ${response.status}.`)
  }
  return (await response.json()) as T
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const providerPath = (id: string) => `/api/settings/providers/${encodeURIComponent(id)}`

export const getSettings = () => request<SettingsView>('/api/settings')

export const saveKey = (provider: string, apiKey: string) => request<SettingsView>(providerPath(provider), json('PUT', { apiKey }))

export const removeProvider = (provider: string) => request<SettingsView>(providerPath(provider), { method: 'DELETE' })

export const saveModel = (model: ModelRef) => request<SettingsView>('/api/settings/model', json('PUT', { provider: model.provider, model: model.id }))
