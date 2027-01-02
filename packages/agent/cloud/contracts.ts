import type { Rejection } from '../../relay/src/wire'
import type { PiScope, PiFiles } from '@bangent/protocol'
import type { ChangeProjectDefault, ProjectDefault, DirectoryEntry, ModelRef, ModelTunings, ProviderConfig, SessionResult, SessionSummary, TokenTotals } from '@bangent/protocol'

export type Settings = {
  BANGENT_PROVIDER?: string
  OPENAI_API_KEY?: string
  ANTHROPIC_API_KEY?: string
  GEMINI_API_KEY?: string
}
export type CustomProvider = ProviderConfig & {
  id: string
  apiKey: string
  headers: Record<string, string>
}
export type SessionContext = {
  pi?: PiScope
  providerRevision?: string
  session: SessionSummary & { cwd: string }
  model: ModelRef
  memory: string
  capture?: string
  brief?: { revision: string; body: string }
  thinking?: string
  defaults?: Array<ProjectDefault>
  nodeId?: string
}
export type Computer = {
  platform(caller: string, request: Request): Promise<Response>
  changeDefault(id: string, change: ChangeProjectDefault): Promise<void>
  saveBrief(id: string, previous: string, body: string): Promise<void>
  context(id: string, question?: string, currentProject?: string): Promise<SessionContext | Pick<SessionContext, 'session' | 'providerRevision'>>
  customProviders?(): Promise<{ revision: string; providers: Array<CustomProvider>; overrides?: ModelTunings }>
  digest?(sessionId: string, since: number): Promise<Array<{ id: string; title: string; excerpt: string; at: number }>>
  updateSession(id: string, patch: {
    running?: boolean; hasMessages?: boolean; title?: string; result?: SessionResult; excerpt?: string; waiting?: boolean; scheduled?: boolean
  }): Promise<void>
  recordUsage(sessionId: string, call: { id: string; provider: string; model: string; tokens: TokenTotals; cost: number }): Promise<void>
  attachment(id: string, sessionId: string): Promise<{ filename: string; mediaType: string; data: Uint8Array }>
}
export type Workspace = {
  piFiles(global: boolean, trusted: boolean): Promise<PiFiles>
  read(path: string): Promise<Uint8Array>
  write(path: string, data: Uint8Array, sessionId: string, expectedHash?: string): Promise<void>
  list(dir: string): Promise<Array<DirectoryEntry>>
  files(q?: string): Promise<Array<string>>
  grep(pattern: string, path?: string): Promise<string>
}
export type Command = { requires?: Record<string, number>; prefers?: Record<string, number>; sessionId?: string; project: string; jobId: string; command: string; nodeId?: string; gpu?: boolean }
type Job = { state: 'queued' | 'starting' | 'running' | 'stopping' | 'succeeded' | 'failed' | 'stopped' | 'interrupted'; exitCode: number | null; error?: string }
export type Relay = {
  start(input: Command): Promise<Job | Rejection>
  status(jobId: string, watcher?: string): Promise<(Job & { output: string; watching?: boolean }) | null>
  stop(jobId: string): Promise<void>
}
export type Env = Settings & {
  GITHUB_TOKEN?: string
  TAVILY_API_KEY?: string
  BRAVE_SEARCH_API_KEY?: string
  BANGENT_BROWSER_ACCOUNT?: string
  BANGENT_BROWSER_TOKEN?: string
  BANGENT_NOTIFY_URL?: string
  COMPUTER: { getByName(name: string): Computer }
  WORKSPACES: { getByName(name: string): Workspace }
  RELAY: { getByName(name: string): Relay }
}

export class ClientError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

export async function sha256(data: string | Uint8Array) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data.slice()
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex()
}
