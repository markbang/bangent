import type { PiChange, PiPreferences } from '@bangent/protocol'
import { encodeMemoryProject, foldedTranscript, memoryPageHeader, memoryProjectHeader, paths, richViewsHeader } from '@bangent/protocol';
import type { AnswerAction, CurrentAnswer, FirstMemoryFrame, FollowUpAction, FollowUpsAnswer, Workbench } from '@bangent/protocol'
import { observeMemory, submissionAnswer } from './first-memory'
import type { CommandVariable, CommandVariableInput, ComputerInfo, DeviceChoice, Devices, NodeActivity, NodeSummary, FileManifest, Pairing, Placement, ProjectBrief, ProviderDraft } from '@bangent/protocol'
import type { MemoryPage } from './first-memory'
import type { ChangeProjectDefault, ChangeProjectMemory, ProjectDefaultCount, ProjectDefaults, ProjectMemoryResult, ToolResult, TrustQuestion } from '@bangent/protocol'
import type { ApiErrorBody, AttachmentAnswer, AttachmentChunkAnswer, AttachmentReference, AttachmentUpload, AttachmentUploadAnswer, AuthState, BashBody, BeginUploadBody, ChoicesAnswer, CommandsAnswer, CreateProjectBody, CreateSessionBody, Credentials, DiagnosticsReport, DirectoryList, FileList, ForkPoints, HealthStatus, ModelRef, ModelsAnswer, Ok, PiStateInfo, Project, ProjectAnswer, ProjectList, PromptAnswer, PromptBody, ServerConfig, SessionAnswer, SessionListPage, SessionListEvent, SessionRecord, SessionHistory, SessionHistoryAfter, SessionSearchAnswer, SessionSearchBody, SessionSnapshot, SessionStats, SessionSummary, SharedSession, ProviderBody, SettingsView, SetupCredentials, PiExtensionList, SignedIn, TrustChoice, UiAnswer, UsageReport } from '@bangent/protocol';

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
  /** Request editable collections on compact v2 transcript reads only. */
  collections?: boolean
  /** Accept rich programs (including collections) on compact v2 reads and submit versioned edits. */
  richViews?: boolean
  /** Origin of the server, e.g. `http://127.0.0.1:3000`. Empty for the page's own origin. */
  baseUrl?: string
  /** Sends every request; a browser passes one that adds the CSRF header, other clients their credentials. */
  fetch?: (input: string, init: RequestInit) => Promise<Response>
}

/** Per call: an `AbortSignal`, and `keepalive` for a request that must outlive the page. */
export type CallOptions = Pick<RequestInit, 'signal' | 'keepalive'>

type TranscriptOptions = CallOptions & {
  compact?: boolean
  /** On compact reads, true opts into v1 only; 2 accepts both v1 and v2. */
  openUI?: boolean | 2
}
type PageOptions = TranscriptOptions & { folded?: boolean }
type HistoryOptions = PageOptions & { traceEpoch?: string; end?: number }

function transcriptQuery({ compact, openUI, traceEpoch, collections, end }: HistoryOptions & Pick<ClientOptions, 'collections'>, page?: { before: string } | { after: string }): string {
  const query = new URLSearchParams(page)
  if (compact) {
    query.set('compact', '1')
    if (openUI === true || openUI === 2) {query.set('openui', openUI === true ? '1' : '2')}
    if (openUI === 2 && collections) {query.set('collections', '1')}
  }
  if (traceEpoch !== undefined) {query.set('traceEpoch', traceEpoch)}
  if (end !== undefined) {query.set('end', String(end))}
  return query.size === 0 ? '' : `?${query}`
}

/** One page of the rail: a project id or `all` (the default), an optional search, and the cursor of the page before. */
export type SessionListQuery = { scope?: string; q?: string; archived?: boolean; before?: string; limit?: number }

function pageQuery({ scope, q, archived, before, limit }: SessionListQuery): string {
  const search = new URLSearchParams()
  if (scope !== undefined) {search.set('scope', scope)}
  if (q !== undefined && q !== '') {search.set('q', q)}
  if (archived) {search.set('archived', '1')}
  if (before !== undefined) {search.set('before', before)}
  if (limit !== undefined) {search.set('limit', String(limit))}
  return search.size === 0 ? '' : `?${search}`
}

/** One record of a session's stream and the cursor after it; records without an id (`bangent_reset`) carry none. */
export type StreamedRecord = { cursor?: string; record: SessionRecord }

const jsonBody = (method: string, body: unknown, options?: CallOptions): RequestInit => ({
  ...options,
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

// A server that predates edits ignores unknown properties, but rejects unknown prompt modes.
function promptRequest(body: PromptBody) {
  if (body.answerEdit === undefined) {
    if (body.draftBase !== undefined) {throw new Error('Only an answer edit can consume a saved draft.')}
    return jsonBody('POST', body)
  }
  if (body.behavior !== undefined || !body.requestId) {throw new Error('Submit changes separately with a request id.')}
  return jsonBody('POST', { ...body, behavior: 'answerEdit' })
}

// The endpoint contract supplies the response type; malformed JSON still rejects.
const responseJson = <T>(response: Response): Promise<T> => response.json()

async function errorOf(response: Response, method: string, path: string): Promise<ApiError> {
  const body = await responseJson<ApiErrorBody | null>(response).catch(() => null)
  const error = body?.error
  const message = error?.message ?? `${method} ${path} failed with ${response.status}.`
  return new ApiError(response.status, error?.code ?? 'unknown', message, error ? body : undefined)
}

async function* readFrames<T>(response: Response, signal?: AbortSignal): AsyncGenerator<{ cursor?: string; record: T }> {
  if (!response.body) {return}
  const reader = response.body.pipeThrough(new TextDecoderStream(), { signal }).getReader()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {return}
      buffer += value.replaceAll(/\r\n?/g, '\n')
      for (let at = buffer.indexOf('\n\n'); at !== -1; at = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        let cursor: string | undefined
        const data: Array<string> = []
        for (const line of block.split('\n')) {
          if (line.startsWith('id:')) {cursor = line.slice(3).trim()}
          else if (line.startsWith('data:')) {data.push(line.slice(5).replace(/^ /, ''))}
        }
        if (data.length > 0) {
          // oxlint-disable-next-line typescript/no-unsafe-assignment -- The stream endpoint defines T; frames are decoded without schema validation.
          const record: T = JSON.parse(data.join('\n'))
          yield { ...(cursor !== undefined && { cursor }), record }
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export const readRecords = (response: Response): AsyncGenerator<StreamedRecord> => readFrames<SessionRecord>(response)

export function createClient({ baseUrl = '', collections: lists, richViews, fetch: send = (input, init) => globalThis.fetch(input, init) }: ClientOptions = {}) {
  const origin = baseUrl.replace(/\/+$/, '')
  const collections = richViews || lists

  function declareViews(init: RequestInit, enabled: boolean): RequestInit {
    if (!richViews || !enabled) {return init}
    const headers = new Headers(init.headers)
    headers.set(richViewsHeader, '1')
    return { ...init, headers }
  }

  function pageRequest({ compact, openUI, folded, signal, keepalive }: PageOptions): RequestInit {
    return declareViews({ signal, keepalive, ...(folded && { headers: { accept: foldedTranscript } }) }, !!compact && openUI === 2)
  }

  const submission = (body: PromptBody) => declareViews(promptRequest(body), body.answerEdit !== undefined)

  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await send(`${origin}${path}`, init)
    if (!response.ok) {throw await errorOf(response, init.method ?? 'GET', path)}
    return response
  }

  const read = async <T>(path: string, init?: RequestInit): Promise<T> => responseJson<T>(await call(path, init))

  function fileReader(files: (id: string) => string, preview: (id: string, path: string) => string, recent = false) {
    return {
      preview: async (id: string, path: string, options?: CallOptions) => (await call(preview(id, path), options)).blob(),
      rootDirectory: (id: string, options?: CallOptions) => read<DirectoryList>(`${files(id)}?dir=${recent ? '&recent=1' : ''}`, options),
      directory: async (id: string, directory: string, options?: CallOptions) =>
        (await read<DirectoryList>(`${files(id)}?dir=${encodeURIComponent(directory)}`, options)).entries,
      files: async (id: string, query: string, options?: CallOptions) =>
        (await read<FileList>(`${files(id)}?q=${encodeURIComponent(query)}`, options)).files,
    }
  }

  return {
    /** Never throws for an unhealthy server: 503 answers `{ ok: false }`. */
    async health(options?: CallOptions): Promise<HealthStatus> {
      const response = await send(`${origin}${paths.health}`, { ...options })
      if (response.ok || response.status === 503) {return responseJson<HealthStatus>(response)}
      throw await errorOf(response, 'GET', paths.health)
    },

    config: (options?: CallOptions) => read<ServerConfig>(paths.config, { ...options }),

    auth: {
      state: (options?: CallOptions) => read<AuthState>(paths.authState, { ...options }),
      /** Makes the admin account while none exists, and signs it in. */
      setup: (credentials: SetupCredentials) => read<SignedIn>(paths.setup, jsonBody('POST', credentials)),
      login: (credentials: Credentials) => read<SignedIn>(paths.login, jsonBody('POST', credentials)),
      logout: async () => void (await call(paths.logout, { method: 'POST' })),
      me: (options?: CallOptions) => read<SignedIn>(paths.me, { ...options }),
    },

    computer: {
      info: (options?: CallOptions) => read<ComputerInfo>(paths.computer, options),
      activity: (session: string, options?: CallOptions) => read<{ jobs: Array<NodeActivity>; nodes?: Array<NodeSummary> }>(paths.nodeActivity(session), options),
      devices: (project?: string, options?: CallOptions) => read<Devices>(project ? `${paths.nodes}?project=${encodeURIComponent(project)}` : paths.nodes, options),
      pair: () => read<Pairing>(paths.pair, { method: 'POST' }),
      revoke: (id: string) => read<Ok>(paths.device(id), { method: 'DELETE' }),
      stop: (job: string) => read<Ok>(paths.stopJob(job), { method: 'POST' }),
      select: (project: string, selection: DeviceChoice) => read<{ selection: DeviceChoice }>(paths.selectDevice, jsonBody('POST', { ...selection, project })),
      manifest: (id: string, options?: CallOptions) => read<FileManifest>(paths.manifest(id), options),
      relocate: (id: string, path: string, hash: string, destination: Placement) => read<Ok>(paths.storage(id), jsonBody('POST', { path, hash, ...destination })),
      brief: (id: string, options?: CallOptions) => read<ProjectBrief>(paths.brief(id), options),
      saveBrief: (id: string, brief: ProjectBrief) => read<ProjectBrief>(paths.brief(id), jsonBody('PUT', brief)),
    },
    settings: {
      pi: (project?: string, options?: CallOptions) => read<PiPreferences>(paths.piResources + (project ? `?project=${encodeURIComponent(project)}` : ''), { ...options }),
      changePi: (body: PiChange) => read<PiPreferences>(paths.piResources, jsonBody('PUT', body)),
      get: (options?: CallOptions) => read<SettingsView>(paths.settings, { ...options }),
      diagnostics: (options?: CallOptions) => read<DiagnosticsReport>(paths.settingsDiagnostics, { ...options }),
      saveProvider: (provider: string, body: ProviderBody) => read<SettingsView>(paths.settingsProvider(provider), jsonBody('PUT', body)),
      saveKey: (provider: string, apiKey: string) => read<SettingsView>(paths.settingsProvider(provider), jsonBody('PUT', { apiKey })),
      discoverModels: (draft: ProviderDraft, options?: CallOptions) =>
        read<{ models: Array<string> }>(paths.discoverModels, jsonBody('POST', draft, options)),
      testProvider: (draft: ProviderDraft, options?: CallOptions) => read<Ok>(paths.testProvider, jsonBody('POST', draft, options)),
      saveManagedProvider: (draft: ProviderDraft) => draft.id
        ? read<SettingsView>(paths.settingsProvider(draft.id), jsonBody('PUT', draft))
        : read<SettingsView>(paths.settingsProviders, jsonBody('POST', draft)),
      removeProvider: (provider: string, revision?: string) => read<SettingsView>(paths.settingsProvider(provider), {
        method: 'DELETE', ...(revision && { headers: { 'if-match': `"${revision}"` } }),
      }),
      saveModel: (model: ModelRef, thinking?: string) =>
        read<SettingsView>(paths.settingsModel, jsonBody('PUT', { provider: model.provider, model: model.id, ...(thinking !== undefined && { thinking }) })),
      saveModelOverrides: (modelOverrides: SettingsView['modelOverrides'], revision?: string) =>
        read<SettingsView>(paths.settingsModelOverrides, jsonBody('PUT', { modelOverrides, revision })),
      saveVariable: (variable: CommandVariableInput) => read<SettingsView>(paths.settingsEnvironment, jsonBody('PUT', variable)),
      removeVariable: ({ name, revision }: CommandVariable) =>
        read<SettingsView>(paths.settingsEnvironment, jsonBody('DELETE', { name, revision })),
      extensions: (options?: CallOptions) => read<PiExtensionList>(paths.extensions, { ...options }),
      addExtension: (name: string) => read<PiExtensionList>(paths.extensions, jsonBody('POST', { name })),
      removeExtension: (name: string) => read<PiExtensionList>(paths.extensions, jsonBody('DELETE', { name })),
    },

    deleteProject: async (projectId: string): Promise<void> => void (await call(paths.project(projectId), { method: 'DELETE' })),
    projects: (options?: CallOptions) => read<ProjectList>(paths.projects, { ...options }),
    projectFiles: fileReader(paths.projectFiles, paths.projectPreview),
    projectDefaultCount: (project: string, options?: CallOptions) => read<ProjectDefaultCount>(paths.projectDefaultCount(project), options),
    projectMemory: (project: string, options?: CallOptions) => read<ProjectMemoryResult>(paths.projectMemory(project), options),
    /** Confirm against the version just shown in this project and login. Never replay a conflict. */
    changeProjectMemory: (project: string, change: ChangeProjectMemory, options?: CallOptions) =>
      read<ProjectMemoryResult>(paths.projectMemory(project), jsonBody('PATCH', change, options)),
    /** Every model call of the account's sessions over the last 53 weeks, by day in `timeZone` (an IANA name), model and project. */
    usage: (timeZone: string, options?: CallOptions) => read<UsageReport>(paths.usage(timeZone), { ...options }),
    createProject: async (body: CreateProjectBody): Promise<Project> => (await read<ProjectAnswer>(paths.projects, jsonBody('POST', body))).project,

    shared: {
      session: (id: string, options?: CallOptions) => read<SharedSession>(paths.sharedSession(id), { ...options }),
    },

    sessions: {
      acknowledgeResult: async (id: string, resultId: string) => void (await call(paths.acknowledgeResult(id), jsonBody('POST', { resultId }))),
      setShared: async (id: string, shared: boolean): Promise<SessionSummary> => (await read<SessionAnswer>(paths.session(id), jsonBody('PATCH', { shared }))).session,
      list: (query: SessionListQuery = {}, options?: CallOptions): Promise<SessionListPage> =>
        read<SessionListPage>(`${paths.sessions}${pageQuery(query)}`, { ...options }),
      async *watchList(options?: CallOptions): AsyncGenerator<SessionListEvent> {
        const response = await call(paths.sessions, { ...options, headers: { accept: 'text/event-stream' } })
        for await (const { record } of readFrames<SessionListEvent>(response)) {yield record}
      },
      create: async (body: CreateSessionBody = {}): Promise<SessionSummary> => (await read<SessionAnswer>(paths.sessions, jsonBody('POST', body))).session,
      /** The session's view and the cursor to follow it from; starts its Pi unless the project's trust is undecided. */
      get: (sessionId: string, options: PageOptions = {}) =>
        read<SessionSnapshot>(`${paths.session(sessionId)}${transcriptQuery({ ...options, collections })}`, pageRequest(options)),
      /** The page before `before`; `traceEpoch` pins it to the transcript revision of the originating read. */
      history: (sessionId: string, before: string, options: HistoryOptions = {}) =>
        read<SessionHistory>(`${paths.history(sessionId)}${transcriptQuery({ ...options, collections }, { before })}`, pageRequest(options)),
      /** The page from `after` onwards: what a reader scrolling down from a restored position reads next. */
      historyAfter: (sessionId: string, after: string, options: HistoryOptions = {}) =>
        read<SessionHistoryAfter>(`${paths.history(sessionId)}${transcriptQuery({ ...options, collections }, { after })}`, pageRequest(options)),
      search: (sessionId: string, body: SessionSearchBody, options?: CallOptions) =>
        read<SessionSearchAnswer>(paths.search(sessionId), jsonBody('POST', body, options)),
      /** Only on explicit request. Display as inert text, never as part of the conversation. */
      originalReply: (sessionId: string, originalReplyId: string, options?: CallOptions) =>
        read<{ text: string }>(paths.originalReply(sessionId), jsonBody('POST', { originalReplyId }, options)),
      toolResult: (sessionId: string, callId: string, options?: CallOptions) => read<ToolResult>(paths.toolResult(sessionId, callId), options),
      /** The session's records after `cursor`; ends with `bangent_reset` when the cursor cannot be continued. */
      async *events(sessionId: string, cursor: string, { compact, openUI, ...options }: TranscriptOptions = {}): AsyncGenerator<StreamedRecord> {
        const init = declareViews({ ...options, headers: { accept: 'text/event-stream', 'last-event-id': cursor } }, !!compact && openUI === 2)
        yield* readRecords(await call(`${paths.events(sessionId)}${transcriptQuery({ compact, openUI, collections })}`, init))
      },
      /** An exact project id, or omit for the workspace. Independent of the rail page and search. */
      workbench: (project?: string, options?: CallOptions) =>
        read<Workbench>(project === undefined ? paths.workbench : `${paths.workbench}?project=${encodeURIComponent(project)}`, options),
      followUps: (sessionId: string, options?: CallOptions) => read<FollowUpsAnswer>(paths.followUps(sessionId), { ...options }),
      changeFollowUp: (sessionId: string, body: FollowUpAction, options?: CallOptions) =>
        read<FollowUpsAnswer>(paths.followUps(sessionId), jsonBody('POST', body, options)),
      changeAnswer: (sessionId: string, body: AnswerAction, options?: CallOptions) =>
        read<{ currentAnswer: CurrentAnswer }>(paths.answer(sessionId), declareViews(jsonBody('POST', body, options), true)),
      prompt: (sessionId: string, body: PromptBody) => read<PromptAnswer>(paths.prompt(sessionId), submission(body)),
      /** First attempt only. Retry through prompt with the same requestId; leaving the page never cancels submission. */
      async firstPrompt(sessionId: string, body: PromptBody & { requestId: string }, page: MemoryPage): Promise<PromptAnswer> {
        const init = submission(body)
        const project = encodeMemoryProject(page.project)
        if (!project || page.signal.aborted) {
          page.update(undefined)
          return read<PromptAnswer>(paths.prompt(sessionId), init)
        }
        const headers = new Headers(init.headers)
        const pageId = crypto.randomUUID()
        headers.set(memoryPageHeader, pageId)
        headers.set(memoryProjectHeader, project)
        headers.set('accept', 'text/event-stream')
        const response = await call(paths.prompt(sessionId), { ...init, headers })
        if (!response.headers.get('content-type')?.startsWith('text/event-stream')) {
          page.update(undefined)
          return responseJson<PromptAnswer>(response)
        }
        const reader = new AbortController()
        const frames = readFrames<FirstMemoryFrame>(response, reader.signal)
        const first = await submissionAnswer(frames, page, reader)
        // Leaving after acceptance abandons the stream, not the submission. Recover only its original disposition.
        if (!first) {return read<PromptAnswer>(paths.prompt(sessionId), init)}
        void observeMemory(frames, page, reader, async challenge => {
          const request = jsonBody('POST', challenge, { signal: reader.signal })
          const proof = new Headers(request.headers)
          proof.set(memoryPageHeader, pageId)
          const reply = await call(paths.memoryCheck(sessionId), { ...request, headers: proof })
          if (reply.status !== 204) {throw new Error('Memory check failed.')}
        }).catch(() => {})
        return first
      },
      /** A `!` command; with `requestId`, a repeat of the same submission is answered, not run again. */
      bash: (sessionId: string, command: string, excludeFromContext = false, requestId?: string) =>
        read<Ok>(paths.bash(sessionId), jsonBody('POST', { command, ...(excludeFromContext && { excludeFromContext }), ...(requestId !== undefined && { requestId }) } satisfies BashBody)),
      abort: (sessionId: string) => read<Ok>(paths.abort(sessionId), { method: 'POST' }),
      choices: (sessionId: string, options?: CallOptions) => read<ChoicesAnswer>(paths.choices(sessionId), { ...options }),
      models: (sessionId: string, options?: CallOptions) => read<ModelsAnswer>(paths.models(sessionId), { ...options }),
      stats: (sessionId: string, options?: CallOptions) => read<SessionStats>(paths.stats(sessionId), { ...options }),
      setModel: async (sessionId: string, model: ModelRef, thinking?: string): Promise<PiStateInfo> => (await read<{ state: PiStateInfo }>(paths.model(sessionId), jsonBody('POST', { ...model, thinking }))).state,
      setThinkingLevel: async (sessionId: string, level: string): Promise<PiStateInfo> => (await read<{ state: PiStateInfo }>(paths.thinking(sessionId), jsonBody('POST', { level }))).state,
      commands: async (sessionId: string, options?: CallOptions) => (await read<CommandsAnswer>(paths.commands(sessionId), { ...options })).commands,
      compact: (sessionId: string, instructions?: string) => read<Ok>(paths.compact(sessionId), jsonBody('POST', instructions ? { instructions } : {})),
      forkPoints: async (sessionId: string) => (await read<ForkPoints>(paths.forkPoints(sessionId))).messages,
      fork: async (sessionId: string, entryId: string): Promise<SessionSummary> => (await read<SessionAnswer>(paths.fork(sessionId), jsonBody('POST', { entryId }))).session,
      clone: async (sessionId: string): Promise<SessionSummary> => (await read<SessionAnswer>(paths.clone(sessionId), { method: 'POST' })).session,
      answer: (sessionId: string, requestId: string, answer: UiAnswer) => read<Ok>(paths.ui(sessionId, requestId), jsonBody('POST', answer)),
      trust: (sessionId: string, choice: TrustChoice, project?: string) => read<Ok>(paths.trust(sessionId), jsonBody('POST', { choice, project })),
      projectDefaults: (id: string, project: string, options?: CallOptions) => read<ProjectDefaults | { trust: TrustQuestion }>(paths.projectDefaults(id, project), options),
      changeProjectDefault: (id: string, project: string, change: ChangeProjectDefault, options?: CallOptions) => read<ProjectDefaults>(paths.projectDefaults(id, project), jsonBody('PATCH', change, options)),
      saveDraft: (sessionId: string, draft: string, options?: CallOptions) => read<Ok>(paths.draft(sessionId), jsonBody('PUT', { draft }, options)),
      setArchived: async (sessionId: string, archived: boolean): Promise<SessionSummary> => (await read<SessionAnswer>(paths.session(sessionId), jsonBody('PATCH', { archived }))).session,
      rename: async (sessionId: string, title: string): Promise<SessionSummary> => (await read<SessionAnswer>(paths.session(sessionId), jsonBody('PATCH', { title }))).session,
      setProject: async (sessionId: string, project: string): Promise<SessionSummary> =>
        (await read<SessionAnswer>(paths.session(sessionId), jsonBody('PATCH', { project }))).session,
      /** Hides the session; `restore` brings it back while its restore window is open. */
      delete: async (sessionId: string) => void (await call(paths.session(sessionId), { method: 'DELETE' })),
      restore: async (sessionId: string): Promise<SessionSummary> => (await read<SessionAnswer>(paths.restore(sessionId), { method: 'POST' })).session,
      ...fileReader(paths.files, paths.preview, true),
      /** Which of `paths` exist in the session's project and can be opened in the viewer. */
      checkFiles: async (sessionId: string, files: ReadonlyArray<string>, options?: CallOptions): Promise<Array<string>> =>
        (await read<FileList>(paths.fileCheck(sessionId), jsonBody('POST', { paths: files }, options))).files,
    },

    attachments: {
      /** One request for a whole file; small files only, since a dropped connection sends it again. */
      async upload(sessionId: string, file: Blob, filename: string): Promise<AttachmentReference> {
        const body = new FormData()
        body.append('file', file, filename)
        return (await read<AttachmentAnswer>(paths.attachments(sessionId), { method: 'POST', body })).attachment
      },
      /** Opens a resumable upload and answers where it stands, which is byte 0 unless the file is empty. */
      begin: (sessionId: string, body: BeginUploadBody) => read<AttachmentUploadAnswer>(paths.attachmentUploads(sessionId), jsonBody('POST', body)),
      /** The upload's offset: what a client that lost its connection resumes from. */
      async uploadState(sessionId: string, uploadId: string): Promise<AttachmentUpload> {
        return (await read<AttachmentUploadAnswer>(paths.attachmentUpload(sessionId, uploadId))).upload
      },
      /** Appends the chunk that starts at `offset`; `attachment` arrives with the last one. */
      append: (sessionId: string, uploadId: string, chunk: Uint8Array<ArrayBuffer>, offset: number, options?: CallOptions) =>
        read<AttachmentChunkAnswer>(paths.attachmentUpload(sessionId, uploadId), {
          ...options,
          method: 'PATCH',
          headers: { 'content-type': 'application/octet-stream', 'upload-offset': String(offset) },
          body: chunk,
        }),
      cancel: async (sessionId: string, uploadId: string) => void (await call(paths.attachmentUpload(sessionId, uploadId), { method: 'DELETE' })),
    },
  }
}

export type Client = ReturnType<typeof createClient>
