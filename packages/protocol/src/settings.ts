export type ProviderName = 'fake' | 'pi'

/** `ready`: chats run. `needs-setup`: Pi has no model, which Settings or `models.json` fixes. `unavailable`: Pi cannot start at all. */
export type ProviderStatus = 'ready' | 'needs-setup' | 'unavailable'

export type WorkspaceRootSource = 'env' | 'default'

export type ModelRef = { provider: string; id: string }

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
  /** The entries of `models.json`, and whether each has an `apiKey`. */
  providers: { id: string; key: boolean }[]
  /** The models Pi can use. */
  models: CatalogModel[]
  agentDir: string
  error?: string
}

export type ProviderKeyBody = { apiKey: string }

export type DefaultModelBody = { provider: string; model: string }

/** `GET /api/config`. Never a key. */
export type ServerConfig = {
  provider: ProviderName
  requestedProvider: ProviderName
  status: ProviderStatus
  /** `provider/id` of the model a new Pi chat starts on. */
  model?: string
  /** Pi's agent directory, whose `models.json` and `settings.json` configure it (ADR 0008). */
  agentDir?: string
  /** Why chats fail, or may: Pi cannot start, has no model, one of its files is unusable, or the last run failed. */
  error?: string
  workspaceRoot: string
  workspaceRootSource: WorkspaceRootSource
}

/** `GET /api/health`: 200 with `ok: true`, or 503 with `ok: false`. */
export type HealthStatus = { ok: boolean }
