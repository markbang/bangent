import {
  type ApiErrorBody,
  type ApplyChangesBody,
  type AttachmentAnswer,
  type AttachmentReference,
  type AuthState,
  type Change,
  type ChangeList,
  type CreateSessionBody,
  type Credentials,
  type FileList,
  type HealthStatus,
  type ModelRef,
  paths,
  type ServerConfig,
  type SessionAnswer,
  type SessionList,
  type SessionListEntry,
  type SessionState,
  type SessionSummary,
  type SessionUpdate,
  type SettingsView,
  type SignedIn,
  type StopAnswer,
} from '@bangent/protocol'

/** A non-2xx answer: its status, the server's error code (`unknown` when the body has none) and the server's message. */
export class ApiError extends Error {
  override name = 'ApiError'

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body?: ApiErrorBody,
  ) {
    super(message)
  }
}

export type ClientOptions = {
  /** Origin of the server, e.g. `http://127.0.0.1:3000`. Empty for the page's own origin. */
  baseUrl?: string
  /** Sends every request; a browser passes one that adds the CSRF header, other clients their credentials. */
  fetch?: (input: string, init: RequestInit) => Promise<Response>
}

/** Per call: an `AbortSignal`, and `keepalive` for a request that must outlive the page. */
export type CallOptions = Pick<RequestInit, 'signal' | 'keepalive'>

const jsonBody = (method: string, body: unknown, options?: CallOptions): RequestInit => ({
  ...options,
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

async function errorOf(response: Response, method: string, path: string): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as Partial<ApiErrorBody> | null
  const error = body?.error
  const message = error?.message ?? `${method} ${path} failed with ${response.status}.`
  return new ApiError(response.status, error?.code ?? 'unknown', message, error ? (body as ApiErrorBody) : undefined)
}

export function createClient({ baseUrl = '', fetch: send = (input, init) => globalThis.fetch(input, init) }: ClientOptions = {}) {
  const origin = baseUrl.replace(/\/+$/, '')

  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await send(`${origin}${path}`, init)
    if (!response.ok) throw await errorOf(response, init.method ?? 'GET', path)
    return response
  }

  const read = async <T>(path: string, init?: RequestInit): Promise<T> => (await (await call(path, init)).json()) as T

  return {
    /** Never throws for an unhealthy server: 503 answers `{ ok: false }`. */
    async health(options?: CallOptions): Promise<HealthStatus> {
      const response = await send(`${origin}${paths.health}`, { ...options })
      if (response.ok || response.status === 503) return (await response.json()) as HealthStatus
      throw await errorOf(response, 'GET', paths.health)
    },

    config: (options?: CallOptions) => read<ServerConfig>(paths.config, { ...options }),

    auth: {
      state: (options?: CallOptions) => read<AuthState>(paths.authState, { ...options }),
      /** Makes the admin account while none exists, and signs it in. */
      setup: (credentials: Credentials) => read<SignedIn>(paths.setup, jsonBody('POST', credentials)),
      login: (credentials: Credentials) => read<SignedIn>(paths.login, jsonBody('POST', credentials)),
      logout: async () => void (await call(paths.logout, { method: 'POST' })),
      me: (options?: CallOptions) => read<SignedIn>(paths.me, { ...options }),
    },

    settings: {
      get: (options?: CallOptions) => read<SettingsView>(paths.settings, { ...options }),
      saveKey: (provider: string, apiKey: string) => read<SettingsView>(paths.settingsProvider(provider), jsonBody('PUT', { apiKey })),
      removeProvider: (provider: string) => read<SettingsView>(paths.settingsProvider(provider), { method: 'DELETE' }),
      saveModel: (model: ModelRef) => read<SettingsView>(paths.settingsModel, jsonBody('PUT', { provider: model.provider, model: model.id })),
    },

    sessions: {
      list: async (options?: CallOptions): Promise<SessionListEntry[]> => (await read<SessionList>(paths.sessions, { ...options })).sessions,
      create: async (body: CreateSessionBody = {}): Promise<SessionSummary> => (await read<SessionAnswer>(paths.sessions, jsonBody('POST', body))).session,
      get: (sessionId: string, options?: CallOptions) => read<SessionState>(paths.session(sessionId), { ...options }),
      save: (sessionId: string, update: SessionUpdate, options?: CallOptions) => read<SessionState>(paths.session(sessionId), jsonBody('PUT', update, options)),
      rename: async (sessionId: string, title: string): Promise<SessionSummary> => (await read<SessionAnswer>(paths.session(sessionId), jsonBody('PATCH', { title }))).session,
      autoTitle: async (sessionId: string, text: string): Promise<SessionSummary> =>
        (await read<SessionAnswer>(paths.autoTitle(sessionId), jsonBody('POST', { text }))).session,
      delete: async (sessionId: string) => void (await call(paths.session(sessionId), { method: 'DELETE' })),
    },

    attachments: {
      async upload(sessionId: string, file: Blob, filename: string): Promise<AttachmentReference> {
        const body = new FormData()
        body.append('file', file, filename)
        return (await read<AttachmentAnswer>(paths.attachments(sessionId), { method: 'POST', body })).attachment
      },
    },

    changes: {
      list: async (sessionId: string): Promise<Change[]> => (await read<ChangeList>(paths.changes(sessionId))).changes,
      apply: async (sessionId: string, body: ApplyChangesBody = {}): Promise<Change[]> =>
        (await read<ChangeList>(paths.applyChanges(sessionId), jsonBody('POST', body))).changes,
      discard: async (sessionId: string, changePaths?: string[]): Promise<Change[]> =>
        (await read<ChangeList>(paths.discardChanges(sessionId), jsonBody('POST', changePaths ? { paths: changePaths } : {}))).changes,
    },

    chat: {
      stop: (runId: string) => read<StopAnswer>(paths.stopRun(runId), { method: 'POST' }),
      answerApproval: async (runId: string, requestId: string, confirmed: boolean) => void (await call(paths.approval(runId, requestId), jsonBody('POST', { confirmed }))),
    },

    files: {
      search: async (query: string, options?: CallOptions): Promise<string[]> =>
        (await read<FileList>(`${paths.files}?q=${encodeURIComponent(query)}`, { ...options })).files,
    },
  }
}

export type Client = ReturnType<typeof createClient>
