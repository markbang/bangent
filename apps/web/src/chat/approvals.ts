import type { ApprovalPartData } from '@bangent/sdk'

export type ApprovalKind = 'delete-session' | 'run-command' | 'pause-sandbox' | 'destroy-sandbox'
export type ApprovalStatus = 'pending' | 'approved' | 'cancelled'
export type ApprovalAction =
  | { kind: 'delete-session'; sessionId: string; title: string }
  | { kind: 'run-command'; sessionId: string; command: string; request?: AgentApprovalRef }
  | { kind: 'pause-sandbox'; sessionId: string; title: string }
  | { kind: 'destroy-sandbox'; sessionId: string; title: string }
/** Where the agent's run waits for this answer: `POST /api/chat/<runId>/approvals/<requestId>`. */
export type AgentApprovalRef = { runId: string; requestId: string }
export type ApprovalRequest = { id: string; action: ApprovalAction; question: string; detail: string; status: ApprovalStatus }
export type ApprovalQueue = readonly ApprovalRequest[]

const questions: Record<ApprovalKind, string> = {
  'delete-session': 'Delete this session?',
  'run-command': 'Run this command in the sandbox?',
  'pause-sandbox': 'Pause this sandbox?',
  'destroy-sandbox': 'Destroy this sandbox?',
}

export function createApproval(action: ApprovalAction, id: string): ApprovalRequest {
  const detail = action.kind === 'run-command' ? action.command : `${action.title} · ${action.sessionId}`
  return { id, action, question: questions[action.kind], detail, status: 'pending' }
}

export function enqueueApproval(queue: ApprovalQueue, request: ApprovalRequest): ApprovalQueue {
  return [...queue, request]
}

export function activeApproval(queue: ApprovalQueue): ApprovalRequest | undefined {
  return queue.find((request) => request.status === 'pending')
}

export function resolveApproval(queue: ApprovalQueue, id: string, status: Exclude<ApprovalStatus, 'pending'>): ApprovalQueue {
  const index = queue.findIndex((request) => request.id === id && request.status === 'pending')
  if (index === -1) return queue
  return queue.map((request, at) => (at === index ? { ...request, status } : request))
}

export function approvalPosition(queue: ApprovalQueue): { current: number; total: number } | undefined {
  const index = queue.findIndex((request) => request.status === 'pending')
  return index === -1 ? undefined : { current: index + 1, total: queue.length }
}

const readonlyPrograms = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'rg', 'find', 'pwd', 'wc', 'echo', 'which', 'tree', 'stat', 'du', 'df'])
const readonlyGit = new Set(['status', 'diff', 'log', 'show', 'blame', 'branch'])

/** A segment is read-only only when its program is on the allowlist; anything unknown asks for approval. */
function isReadonlySegment(segment: string): boolean {
  const [program, subcommand] = segment.trim().split(/\s+/)
  if (!program) return true
  if (program === 'git') return subcommand !== undefined && readonlyGit.has(subcommand)
  if (program === 'find') return !/\s-(delete|exec|execdir|ok)\b/.test(segment)
  return readonlyPrograms.has(program)
}

export function isNonReadonlyCommand(command: string): boolean {
  if (/(^|[^>])>{1,2}(?!&)/.test(command.replace(/\d?>&\d/g, ''))) return true
  return command.split(/&&|\|\||[;|\n]/).some((segment) => !isReadonlySegment(segment))
}

/** Temporary trigger until Pi tool calls are wired: `$ <command>` in the composer asks before it would run. */
export function approvalForComposer(text: string, sessionId: string, id: string): ApprovalRequest | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith('$ ')) return undefined
  const command = trimmed.slice(2).trim()
  if (!command || !isNonReadonlyCommand(command)) return undefined
  return createApproval({ kind: 'run-command', sessionId, command }, id)
}

type PartLike = { type: string; id?: string; data?: unknown }
type ApprovalPart = Pick<ApprovalPartData, 'runId' | 'requestId' | 'command'>

function approvalPart(part: PartLike): ApprovalPart | undefined {
  if (part.type !== 'data-approval' || part.data === null || typeof part.data !== 'object') return undefined
  const { runId, requestId, command } = part.data as Record<string, unknown>
  return typeof runId === 'string' && typeof requestId === 'string' && typeof command === 'string' ? { runId, requestId, command } : undefined
}

/** The request ids of every `data-approval` part, to mark a loaded transcript's approvals as already answered. */
export function approvalPartIds(messages: readonly { parts: readonly PartLike[] }[]): string[] {
  return messages.flatMap((message) => message.parts.flatMap((part) => approvalPart(part)?.requestId ?? []))
}

/** An approval for each `data-approval` part the agent streamed whose request id is not in `seen`, in order. */
export function approvalsFromMessages(messages: readonly { parts: readonly PartLike[] }[], sessionId: string, seen: ReadonlySet<string>): ApprovalRequest[] {
  return messages.flatMap((message) =>
    message.parts.flatMap((part) => {
      const found = approvalPart(part)
      if (!found || seen.has(found.requestId)) return []
      const { runId, requestId, command } = found
      return [createApproval({ kind: 'run-command', sessionId, command, request: { runId, requestId } }, requestId)]
    }),
  )
}
