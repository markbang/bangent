import type { UIMessage } from 'ai'

/** `POST /api/chat` answers the new run's id here, before the stream. */
export const runIdHeader = 'x-run-id'
/** The directory the run's tools work in, when the server has one per session. */
export const workspaceHeader = 'x-workspace'

/** Where a stream resumes: SSE `id`, `Last-Event-ID` and `?cursor=` all carry it as `<runId>:<seq>`. */
export type Cursor = { runId: string; seq: number }

export const formatCursor = ({ runId, seq }: Cursor) => `${runId}:${seq}`

/** `id` names the chat session; a server with a workspace per session requires it. */
export type ChatRequestBody = { id?: string; messages: UIMessage[]; model?: string }

/** The `data-approval` part: answer it at `paths.approval(runId, requestId)`. */
export type ApprovalPartData = { runId: string; requestId: string; approvalId: string; question: string; command: string }

export type ApprovalAnswerBody = { confirmed: boolean }

export type StopAnswer = { ok: true; stopped: boolean }

export type FileList = { files: string[] }
