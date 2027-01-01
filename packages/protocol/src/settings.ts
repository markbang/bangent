import type { ModelRef } from './pi'

/** `pi`: Pi on the models of its agent directory. `fake`: the same Pi on a local stub model, for the UI and tests. */
export type ProviderName = 'fake' | 'pi'

/** `ready`: chats run. `needs-setup`: Pi has no model, which Settings or `models.json` fixes. `unavailable`: Pi cannot start at all. */
export type ProviderStatus = 'ready' | 'needs-setup' | 'unavailable'

export type WorkspaceRootSource = 'env' | 'default'

export type CatalogModel = ModelRef & {
  providerName?: string
  name?: string
  /** Effective token capacity reported by this Pi runtime, not usage or the manufacturer's maximum. */
  contextWindow?: number
  maxTokens?: number
  /** The thinking levels Pi offers this model, `off` first; empty when Pi has no model. */
  thinkingLevels?: Array<string>
  /** The level a new session of this model starts on. */
  thinkingLevel?: string
}

export const modelKey = ({ provider, id }: ModelRef): string => `${provider}/${id}`

export const modelThinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const contextWindowLimits = { min: 4096, max: 10_000_000 } as const
export type ModelTuning = {
  contextWindow?: number
  maxTokens?: number
  thinkingLevels?: Array<string>
  thinkingLevel?: string
}
export type ModelTunings = Record<string, ModelTuning>

/** Values are write-only. Replacing or deleting a variable requires the current revision. */
export type CommandVariable = { name: string; revision: string }
export type CommandVariableInput = { name: string; value: string; revision?: string }

/** `GET /api/settings`: what Pi makes of its agent directory. Never a key. */
export type SettingsView = {
  computer?: boolean
  provider: ProviderName
  status: ProviderStatus
  /** `provider/id` a new Pi chat starts on, when Pi has one. */
  model: string | null
  /** The entries of `models.json`; never a key. */
  providers: Array<SettingsProvider>
  /** The models Pi can use. */
  models: Array<CatalogModel>
  /** The top-level `modelOverrides` object of `models.json`; all model fields, no keys. */
  // oxlint-disable-next-line quality/no-unsafe-dictionary-type -- Pi owns each provider's override schema.
  modelOverrides: Record<string, unknown>
  /** On Workers overrides are keyed by modelKey, independent of the default model. */
  modelRevision?: string
  environment?: Array<CommandVariable>
  agentDir: string
  error?: string
}

export const providerApis = ['openai-responses', 'openai-completions', 'anthropic-messages', 'google-generative-ai'] as const
export type ProviderApi = (typeof providerApis)[number]
export type ProviderConfig = { name: string; api: ProviderApi; baseUrl: string; models: Array<string> }
export type ManagedProvider = {
  id: string
  managed: true
  key: boolean
  revision: string
  config: ProviderConfig
  headerNames: Array<string>
}

/** Only the request can contain secrets. Omitted values reuse the saved secret at the same endpoint. */
export type ProviderDraft = ProviderConfig & {
  id?: string
  revision?: string
  apiKey?: string
  headers: Array<{ name: string; value?: string }>
}

export type SettingsProvider = ManagedProvider | {
  managed?: false
  id: string
  /** Whether `models.json` has an `apiKey` for this provider; the key itself is never returned. */
  key: boolean
  /** The provider entry without `apiKey`, as Pi reads it. */
  // oxlint-disable-next-line quality/no-unsafe-dictionary-type -- Pi owns the provider-specific fields.
  config: Record<string, unknown>
}

/** `PUT /api/settings/providers/:id`: `config` replaces the provider entry (except `apiKey`); omitted fields are kept. */
export type ProviderBody = {
  apiKey?: string
  config?: SettingsProvider['config']
}


/** The model a new chat starts on, and the thinking level it starts at. */
export type DefaultModelBody = { provider: string; model: string; thinking?: string }

export type PiExtension = { name: string; version: string }
export type PiExtensionList = { extensions: Array<PiExtension> }

/** `GET /api/config`. Never a key. */
export type ServerConfig = {
  computer?: boolean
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

export type DiagnosticsServerStatus = 'ok'
export type DiagnosticsServerCode = 'ready'

export type DiagnosticsAgentStatus = 'ok' | 'needs-setup' | 'unreachable' | 'unknown'
export type DiagnosticsAgentCode = 'ready' | 'needs-setup' | 'pi-unavailable' | 'agent-unreachable' | 'timeout'

export type DiagnosticsSandboxStatus = 'ok' | 'unreachable' | 'unknown'
export type DiagnosticsSandboxMode = 'remote' | 'local' | 'unknown'
export type DiagnosticsSandboxCode = 'remote' | 'local' | 'sandbox-unreachable' | 'agent-unreachable' | 'timeout'

export type DiagnosticsModelStatus = 'ready' | 'needs-setup' | 'unavailable' | 'unknown'
export type DiagnosticsModelCode = 'ready' | 'needs-setup' | 'pi-unavailable' | 'agent-unreachable'

/** `GET /api/settings/diagnostics`: sanitized connectivity check across Server, Agent, Sandbox and default model. Never includes secrets, URLs or paths. */
export type DiagnosticsReport = {
  checkedAt: number
  server: {
    status: DiagnosticsServerStatus
    latencyMs: number
    code: DiagnosticsServerCode
  }
  agent: {
    status: DiagnosticsAgentStatus
    latencyMs: number
    code: DiagnosticsAgentCode
  }
  sandbox: {
    status: DiagnosticsSandboxStatus
    mode: DiagnosticsSandboxMode
    latencyMs: number
    code: DiagnosticsSandboxCode
  }
  model: {
    status: DiagnosticsModelStatus
    provider: string | null
    model: string | null
    code: DiagnosticsModelCode
  }
}
