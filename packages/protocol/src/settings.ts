import type { ModelRef } from './pi'

/** `pi`: Pi on the models of its agent directory. `fake`: the same Pi on a local stub model, for the UI and tests. */
export type ProviderName = 'fake' | 'pi'

/** `ready`: chats run. `needs-setup`: Pi has no model, which Settings or `models.json` fixes. `unavailable`: Pi cannot start at all. */
export type ProviderStatus = 'ready' | 'needs-setup' | 'unavailable'

export type WorkspaceRootSource = 'env' | 'default'

export type CatalogModel = ModelRef & {
  name?: string
  /** Effective token capacity reported by this Pi runtime, not usage or the manufacturer's maximum. */
  contextWindow?: number
}

export const modelKey = ({ provider, id }: ModelRef): string => `${provider}/${id}`

/** `GET /api/settings`: what Pi makes of its agent directory. Never a key. */
export type SettingsView = {
  provider: ProviderName
  status: ProviderStatus
  /** `provider/id` a new Pi chat starts on, when Pi has one. */
  model: string | null
  /** The entries of `models.json`; never a key. */
  providers: SettingsProvider[]
  /** The models Pi can use. */
  models: CatalogModel[]
  agentDir: string
  error?: string
}

export type SettingsProvider = {
  id: string
  /** Whether `models.json` has an `apiKey` for this provider. */
  key: boolean
  baseUrl?: string
  api?: string
  /** The ids of this provider's models, when it declares its own. */
  models?: string[]
}

/** `PUT /api/settings/providers/:id`: omitted fields are kept; an empty baseUrl, api or models clears it. */
export type ProviderBody = {
  apiKey?: string
  baseUrl?: string
  api?: string
  models?: string[]
}


export type DefaultModelBody = { provider: string; model: string }

/** `GET /api/config`. Never a key. */
export type ServerConfig = {
  provider: ProviderName
  requestedProvider: ProviderName
  status: ProviderStatus
  /** `provider/id` of the model a new session starts on. */
  model?: string
  /** The platform's agent directory for Pi: `PI_CODING_AGENT_DIR`, else the `platform` project under the workspace root (ADR 0014). */
  agentDir: string
  /** Why sessions fail, or may: Pi cannot start, has no model, or one of its files is unusable. */
  error?: string
  workspaceRoot: string
  workspaceRootSource: WorkspaceRootSource
}

/** `GET /api/health`: 200 with `ok: true`, or 503 with `ok: false`. */
export type HealthStatus = { ok: boolean }
