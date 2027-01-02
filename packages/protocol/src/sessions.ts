import type { AgentMessage, AssistantMessage, ModelRef, PiCommandInfo, TextContent, ThinkingContent, ToolCall, UiAnswer, UiDialog } from './pi'
import type { AnswerEdit } from './current-answer'
import type { SessionView } from './session-view'
import type { CatalogModel } from './settings'

/** A directory a session can work in: the workspace root (`id` `.`) or one of its directories. */
export type Project = { id: string; name: string; path: string; isHome?: boolean }

export type ProjectList = { root: string; projects: Array<Project> }

export type CreateProjectBody = { name: string }

export type ProjectAnswer = { project: Project }

export const projectDefaultLimit = 10
export const projectDefaultLength = 200

/** Check the raw line before trimming: pasted line breaks and invisible controls must not disappear. */
export function validProjectDefault(raw: string) {
  const text = raw.trim()
  return !!text && Array.from(text).length <= projectDefaultLength && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(raw) &&
    !/(?:gh[pousr]_|github_pat_|\bsk-[\w-]{12,}|(?:token|password|secret|api[ _-]?key|密码|密钥|令牌)["']?\s*[:：=]\s*\S|\bbearer\s+\S|authorization:\s*basic\s+\S|:\/\/[^/\s@]+:[^/\s@]+@)/i.test(text)
}

/** Replacing a preference gives it a new id. The ordered ids are a snapshot without the private text. */
export type ProjectDefault = { id: string; text: string }
export type ProjectDefaults = { defaults: Array<ProjectDefault> }
export type ChangeProjectDefault = { confirmed: true } & (
  | { action: 'add'; text: string; expectedIds: ReadonlyArray<string> }
  | { action: 'replace'; id: string; text: string; expectedIds?: ReadonlyArray<string> }
  | { action: 'remove'; id: string; expectedIds?: ReadonlyArray<string> }
)

export type SessionSummary = { id: string; title: string; project: string; archived?: true; shared?: true }

export type SharedSession = { title: string; messages: Array<{ role: 'user' | 'assistant'; text: string }> }

export type SessionResult = { id: string; outcome: 'reply' | 'error' }

export type SessionListEntry = SessionSummary & {
  hasMessages: boolean
  running: boolean
  waiting?: true
  /** The latest unread result. No transcript content travels on the list stream. */
  result?: SessionResult
  updatedAt: number
}

/**
 * `GET /api/sessions`: one page of the rail, newest first, with the counts the scope picker shows. `nextCursor` continues
 * after the page; `null` means there is no page after it.
 */
export type SessionListPage = {
  sessions: Array<SessionListEntry>
  nextCursor: string | null
  /** Live sessions per project id, archived ones left out. */
  counts: Record<string, number>
  archivedCount: number
}

/** `ready` first, once the connection listens; then only the rows that changed. */
export type SessionListEvent =
  | { type: 'ready' }
  | { type: 'upsert'; session: SessionListEntry }
  | { type: 'remove'; id: string }

/** `project` is a `Project.id`; none is the workspace root. */
export type CreateSessionBody = { project?: string }

export type SessionAnswer = { session: SessionSummary }

/** Ongoing schedules in one private chat. Pausing does not extend the original UTC deadline (milliseconds). */
export type FollowUp = { id: string; version: string; paused: boolean } & (
  | { kind: 'ci_until_green'; repo: string; pr: number; expires: number }
  | { kind: 'digest'; daily: string; timeZone: string }
)
export type FollowUpsAnswer = { items: Array<FollowUp> }
/** Only after confirmation, with the opaque version of the schedule the user reviewed. */
export type FollowUpAction = { id: string; version: string; action: 'pause' | 'resume' | 'cancel' }

/** Private summaries only. Resolve questions in the original chat and confirm controls against their current version. */
type WorkbenchChat = { sessionId: string; title: string; project: string }
export type WorkbenchQuestion = WorkbenchChat & { method: UiDialog['method']; question: string }
export type WorkbenchFollowUp = WorkbenchChat & FollowUp & { actions: Array<FollowUpAction['action']> }
export type Workbench = { waiting: Array<WorkbenchQuestion>; followUps: Array<WorkbenchFollowUp> }

/**
 * `GET /api/sessions/:id`: the session's view as the server has folded it, and the cursor to follow it from. `trust` asks the
 * user whether Pi may load the project's own settings, extensions and skills before it starts there.
 *
 * `view.messages` holds only the newest page of the transcript: `history.before` is the cursor of the page before it, or `null`
 * once the whole transcript is loaded.
 */
export type SessionSnapshot = {
  session: SessionSummary & { cwd: string }
  draft: string
  view: SessionView
  cursor: string | null
  history: { before: string | null }
  /** The readable transcript revision, absent while awaiting trust or when Pi failed to start. */
  traceEpoch?: string
  trust?: TrustQuestion
}

/**
 * `GET /api/sessions/:id/history?before=<cursor>`: a page of the messages before the one a snapshot or another page carried, and
 * the cursor of the page before it. The cursor names a Pi message index in the same epoch as a record cursor. An optional
 * `traceEpoch` precondition rejects a different transcript revision with `409 stale-cursor`.
 */
export type SessionHistory = { messages: Array<AgentMessage>; before: string | null }

/** The page that starts at an `?after=` cursor; `after` continues it, and is `null` once the page reaches the newest message. */
export type SessionHistoryAfter = { messages: Array<AgentMessage>; after: string | null; start?: number }

/** `trace=summary` keeps Pi message positions and visible text, but replaces folded tool/thinking spans. */
export type TraceSummaryContent = {
  type: 'traceSummary'
  contentIndex: number
  endIndex: number
  calls: Array<string>
  thoughts: number
}

export type TraceMessage = AgentMessage | (Omit<AssistantMessage, 'content'> & {
  content: Array<(TextContent & { contentIndex: number }) | TraceSummaryContent>
})

export type TraceSnapshot = Omit<SessionSnapshot, 'view'> & {
  view: Omit<SessionView, 'messages'> & { messages: Array<TraceMessage> }
  /** Unlike the SSE epoch, changes when Pi replaces the transcript without restarting. */
  traceEpoch: string
}

export type TraceHistory = { messages: Array<TraceMessage>; before: string | null }

/** The summary page that starts at an `?after=` cursor of the transcript revision; `after` continues it. */
export type TraceHistoryAfter = { messages: Array<TraceMessage>; after: string | null }

export const maxSessionSearchQueryLength = 256

export type SessionSearchView = 'compact' | 'summary'

/** A literal search of the readable transcript. Resume with the exact same query and view (default: compact). */
export type SessionSearchBody = { query: string; cursor?: string; view?: SessionSearchView }

/** All positions are zero-based. `offset` and `length` are UTF-16 units in the identified saved field. */
export type SessionSearchHit = {
  messageIndex: number
  contentIndex: number
  matchIndex: number
  offset: number
  length: number
  field: 'text' | 'thinking' | 'tool-name' | 'tool-target' | 'tool-output' | 'tool-diff' | 'bash-command' | 'bash-output' | 'summary' | 'note'
  toolCallId?: string
  /** Read `/history` ending here in the requested view, with the answer's `traceEpoch` precondition. */
  before: string
}

/** Only `next: null` means the initial transcript's end has been reached, even when `hits` is empty. */
export type SessionSearchAnswer = { hits: Array<SessionSearchHit>; next: string | null; traceEpoch: string }

/** `GET /api/sessions/:id/trace?from=<trace cursor>&end=<exclusive Pi message index>`. Tool output stays on `tool-result`. */
export type TraceDetails = {
  assistants: Array<{ index: number; content: Array<(ThinkingContent | ToolCall) & { contentIndex: number }> }>
  next: number | null
}

/** Pi's own trust choices (`pi docs/security.md`): this folder, its parent, or neither. */
export type TrustQuestion = { cwd: string; parent?: string }

export type TrustChoice = 'trust' | 'trust-parent' | 'distrust'

/** Where a session's event stream resumes: SSE `id`, `Last-Event-ID` and `?cursor=` all carry it as `<epoch>:<seq>`. */
export type Cursor = { epoch: string; seq: number }

export const formatCursor = ({ epoch, seq }: Cursor) => `${epoch}:${seq}`

export function parseCursor(raw: string): Cursor | undefined {
  const match = /^([A-Za-z0-9_-]{1,64}):(\d{1,15})$/.exec(raw.trim())
  return match ? { epoch: match[1], seq: Number(match[2]) } : undefined
}

/**
 * `behavior` queues the prompt while Pi is answering: `steer` before its next model call, `followUp` once it is done.
 * `requestId` names one submission: a repeat of it is answered, not prompted again.
 * `draftBase` on an answer edit identifies the last restored or saved draft (SHA-256 of the exact UTF-8 text, lowercase hex).
 */
export type PromptBody = { requestId?: string; timeZone?: string; text: string; attachments?: Array<string>; behavior?: 'steer' | 'followUp'; answerEdit?: AnswerEdit; draftBase?: string }

export type PromptAnswer = { disposition: 'started' | 'queued' | 'handled' }

export const memoryPageHeader = 'x-bangent-memory-page'
export const memoryProjectHeader = 'x-bangent-memory-project'

/** Compare canonical ASCII header values; invalid project metadata must not prevent submission. */
export function encodeMemoryProject(project: string) {
  if (!project) {return}
  try {return encodeURIComponent(project)} catch {return}
}
export type MemoryExcerpt = { source: string; at: number; excerpt: string; title?: string }
export type AutomaticMemory = { summary: string; pending: Array<MemoryExcerpt>; matches: Array<MemoryExcerpt>; canForget?: true }
export type MemoryChange = { action: 'forget'; source: string } | { action: 'clear' }

/** Current project records, independent of a first prompt's one-page capture. */
export type ProjectMemorySource = MemoryExcerpt & { integrated: boolean }
export type ProjectMemoryResult =
  | { status: 'untrusted' }
  | { status: 'empty' }
  | { status: 'available'; revision: string; memory: { summary: string; sources: Array<ProjectMemorySource> } }
export type ChangeProjectMemory = MemoryChange & { revision: string; confirmed: true }
export type ProjectDefaultCount = { status: 'available'; count: number } | { status: 'untrusted' }
export type MemoryCheck = { check: string; change?: MemoryChange } | { confirm: string; commit?: string }
export type FirstMemoryResult = { status: 'available'; memory: AutomaticMemory } | { status: 'empty'; canClear?: true } | { status: 'unavailable' }
/** Exclusive to the initiating POST. Checks and heartbeats never carry the memory again. */
export type FirstMemoryFrame = PromptAnswer | FirstMemoryResult | { check: string; commit?: string; remaining?: boolean } | { heartbeat: true }

/**
 * A `!` command: runs in the session's directory and, unless excluded, reaches the model with the next prompt. `requestId`
 * names one submission, as a prompt's does: a repeat of it is answered, not run again.
 */
export type BashBody = { requestId?: string; command: string; excludeFromContext?: boolean }

export type ModelBody = ModelRef

export type ThinkingBody = { level: string }

export type ModelsAnswer = { models: Array<CatalogModel>; thinkingLevels: Array<string> }

export type ChoicesAnswer = Pick<ModelsAnswer, 'models'> & CommandsAnswer

export type CommandsAnswer = { commands: Array<PiCommandInfo> }

export type TokenTotals = { input: number; output: number; cacheRead: number; cacheWrite: number; total: number }

export type ContextUsage = { tokens: number | null; contextWindow: number; percent: number | null }

/** `GET /api/sessions/:id/stats`: what Pi reports about this session's usage. */
export type SessionStats = { tokens: TokenTotals; cost: number; contextUsage?: ContextUsage }

export type CompactBody = { instructions?: string }

export type ForkPoints = { messages: Array<{ entryId: string; text: string }> }

export type ForkBody = { entryId: string }

export type UiAnswerBody = UiAnswer

export type TrustBody = { choice: TrustChoice }

export type DraftBody = { draft: string }

/** `""` falls back to the automatic title. */
export type RenameSessionBody = { title: string }

/** Rename any session, or move an unprompted session to another project before its first message. */
export type UpdateSessionBody = { title?: string; project?: string; archived?: boolean; shared?: boolean }

export type Ok = { ok: true }

export const maxAttachmentBytes = 10 * 1024 * 1024

/** Bytes per `PATCH` of a resumable upload: a retry costs one chunk, not the whole file. */
export const maxAttachmentChunkBytes = 1024 * 1024

export type AttachmentReference = { id: string; filename: string; mediaType: string; size: number; url: string }

export type AttachmentAnswer = { attachment: AttachmentReference }

/**
 * A resumable upload: its bytes arrive from `offset` until they reach `size`, so a dropped connection resumes where it stopped.
 * The upload's id is the id of the attachment it becomes.
 */
export type AttachmentUpload = { id: string; filename: string; mediaType: string; size: number; offset: number }

export type BeginUploadBody = { filename: string; mediaType: string; size: number }

/** `attachment` is present once the last byte has landed, and it has already been saved. */
export type AttachmentUploadAnswer = { upload: AttachmentUpload; attachment?: AttachmentReference }

/** The offset the next chunk starts at; `attachment` is present when this chunk completed the file. */
export type AttachmentChunkAnswer = { offset: number; attachment?: AttachmentReference }

export type DirectoryEntry = { name: string; kind: 'folder' | 'file' }
export type RecentEdit = { path: string; sessionId: string; title: string }
export type DirectoryList = { entries: Array<DirectoryEntry>; recent?: Array<RecentEdit> }
export type FileList = { files: Array<string> }
