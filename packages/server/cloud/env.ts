import type { CatalogModel, FollowUp, JsonObject, ModelTunings, ProviderConfig, SharedSession, UiDialog } from '@bangent/protocol'
import type { VolumeCall } from './storage'
import type { WorkspaceDO } from './workspace'

export type Runtime = {
  fetch(request: Request): Promise<Response>
  shared(): Promise<SharedSession>
  workbench(): Promise<{ dialog?: UiDialog; followUps: Array<FollowUp> }>
  branch(entryId?: string): Promise<JsonObject>
  summarize(excerpt: string): Promise<string | undefined>
  backup(): Promise<JsonObject>
  restore(data: unknown): Promise<void>
  refresh(): Promise<void>
  stopBackground(): Promise<void>
  purge(): Promise<void>
}

export type Env = {
  WORKSPACES: DurableObjectNamespace<WorkspaceDO>
  RUNTIMES: { getByName(name: string): Runtime }
  RELAY: {
    getByName(name: string): { fetch(request: Request): Promise<Response>; volume(input: VolumeCall): Promise<Uint8Array> }
  }
  OBJECTS: R2Bucket
  OPENAI_API_KEY?: string
  ANTHROPIC_API_KEY?: string
  GEMINI_API_KEY?: string
  BANGENT_OWNER_EMAIL?: string
  BANGENT_OWNER_PASSWORD?: string
  BANGENT_SETUP_TOKEN?: string
  BANGENT_NTFY_URL?: string
  BANGENT_NTFY_TOKEN?: string
  BANGENT_MEMORY_SUMMARIES?: string
  BANGENT_MODEL?: string
  BANGENT_PROVIDER?: string
  BANGENT_S3_URL?: string
  BANGENT_S3_REGION?: string
  BANGENT_S3_KEY?: string
  BANGENT_S3_SECRET?: string
}
export type CustomProvider = ProviderConfig & {
  id: string
  apiKey: string
  headers: Record<string, string>
}
export type Catalog = (env: Env, custom?: Array<CustomProvider>, overrides?: ModelTunings) => Array<CatalogModel>
export type Probe = (provider: CustomProvider, signal: AbortSignal) => Promise<boolean>
