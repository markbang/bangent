import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import type { Message } from '@earendil-works/pi-ai'
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { CompactionEntry, ROOT_CONVERSATION_ID, defineDoc, defineEntry } from '@earendil-works/pi-durable'
import type { Conversation, EntryRecord, EntryDraft, Storage } from '@earendil-works/pi-durable';
import type { AgentMessage, AssistantMessage, BashExecutionMessage, PromptAnswer, SharedSession, SessionStats, TokenTotals } from '@bangent/protocol'
import type { Editor } from './commands'
import type { SessionEntry } from '@earendil-works/pi-coding-agent'
import { listNotice, standaloneProgram } from '../src/pi/printed-program'
import { branchAnswer } from '../src/pi/current-answer'
import type { AnswerWrite } from '../src/pi/current-answer';
import type { Command } from './contracts'
import type { Schedule } from './schedules'

export type Receipt = { id: string; kind: 'prompt' | 'bash' | 'answer'; disposition: PromptAnswer['disposition']; fingerprint?: string }
export type Terminal = Command & { started: boolean; excludeFromContext: boolean; stopping?: boolean; requestId: string }
export type Saved = {
  editor?: Editor
  draft: string; receipts: Array<Receipt>; terminal?: Terminal; pending?: string; resultId?: string; schedules: Array<Schedule>; zone?: string
}
export const initial = (): Saved => ({ draft: '', receipts: [], schedules: [] })
export const Chat = defineDoc<Saved>({
  kind: 'bangent.chat', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial, checkpointWhen: () => true,
})

export function textOf(message: AgentMessage) {
  if (!('content' in message)) {return ''}
  return typeof message.content === 'string' ? message.content : message.content.map(part => part.type === 'text' ? part.text : '').join('')
}

export function terminalEntry(message: BashExecutionMessage): EntryDraft {
  const content = `Terminal command: ${message.command}\nExit: ${message.exitCode ?? 'interrupted'}\n${message.output}`
  return { kind: 'bangent.bash', data: message, ...(!message.excludeFromContext && { model: [{ role: 'user', content, timestamp: message.timestamp }] }) }
}

// Legacy JSONL can omit usage. Pi's context and compaction estimators use zero to mean unmeasured.
export function withUsage(message: Message): Message {
  if (message.role !== 'assistant' || message.usage) {return message}
  return { ...message, usage: {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  } }
}

export function tokens(usage: NonNullable<Extract<AgentMessage, { role: 'assistant' }>['usage']>): TokenTotals {
  const { input, output, cacheRead, cacheWrite, totalTokens: total } = usage
  return { input, output, cacheRead, cacheWrite, total }
}

export type InputData = { text: string; attachments?: Array<string>; bangentChange?: AnswerWrite }

const input = defineEntry<InputData>('bangent.input')
const original = defineEntry<{ id: string; text: string }>('bangent.original')
const notice = defineEntry<{ text: string; timestamp: number }>('bangent.notice')
const terminal = defineEntry<BashExecutionMessage>('bangent.bash')

function isDisplay(value: unknown): value is Pick<AssistantMessage, 'bangentView' | 'bangentProposal'> {
  return !!value && typeof value === 'object' && ('bangentView' in value || 'bangentProposal' in value)
}

export function isMessage(value: unknown): value is AgentMessage {
  if (!value || typeof value !== 'object' || !('role' in value) || !('timestamp' in value) || typeof value.timestamp !== 'number') {return false}
  if (value.role === 'bashExecution') {return 'command' in value && typeof value.command === 'string' && 'output' in value && typeof value.output === 'string'}
  if (value.role === 'compactionSummary' || value.role === 'branchSummary') {return 'summary' in value && typeof value.summary === 'string'}
  if (!('content' in value)) {return false}
  if (typeof value.content === 'string') {return value.role === 'user' || value.role === 'system' || value.role === 'custom'}
  return Array.isArray(value.content) && value.content.every((part: unknown) => !!part && typeof part === 'object' && 'type' in part && typeof part.type === 'string')
}

// Pi's answer reducer uses only the text, stop reason and Bangent annotations on these entries.
export function sessionEntry(value: { id?: unknown; type?: unknown; message?: unknown }): value is SessionEntry {
  if (typeof value.id !== 'string' || typeof value.type !== 'string') {return false}
  return value.type !== 'message' || 'message' in value && isMessage(value.message)
}

export function visible(message: AgentMessage): AgentMessage | undefined {
  if (message.role === 'assistant') {
    const content = message.content.filter(part => part.type !== 'toolCall' || part.name !== 'bangent_reply')
    if (!content.length && message.content.length) {return}
    return { ...message, content, ...(message.errorMessage && { errorMessage: 'The provider failed. Check the selected model and its credentials.' }) }
  }
  if (message.role === 'toolResult' && message.toolName === 'bangent_reply') {
    if (message.isError || !isDisplay(message.details)) {return}
    const { bangentProposal, bangentView } = message.details
    return { role: 'assistant', content: [{ type: 'text', text: textOf(message) }], timestamp: message.timestamp, stopReason: 'stop',
      ...(bangentView && { bangentView }), ...(bangentProposal && { bangentProposal }) }
  }
  return message
}

export class Transcript {
  readonly entries: Array<EntryRecord> = []
  readonly messages: Array<AgentMessage> = []
  readonly branch: Array<SessionEntry> = []
  readonly stats: SessionStats = { cost: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  private originals = new Map<string, string>()
  private measured?: { length: number; tokens: number }
  answer?: ReturnType<typeof branchAnswer>

  // Pi owns heads, edits and tool ordering. Serve its bounded scans from the immutable
  // root entries we already display; unknown cursors and not-yet-projected commits use SQLite.
  cacheEntries(storage: Storage) {
    const scan = storage.scanEntries.bind(storage)
    const { entries } = this
    storage.scanEntries = async (query, limit, cursor, ctx) => {
      const { conversationId, minEntryId = 0, maxEntryId, order } = query
      if (conversationId !== ROOT_CONVERSATION_ID || order === 'ascending' || maxEntryId === undefined ||
          maxEntryId > (entries.at(-1)?.id ?? -1) || cursor && typeof cursor.transcript !== 'number') {
        return scan(query, limit, cursor, ctx)
      }
      const end = typeof cursor?.transcript === 'number' ? cursor.transcript : entries.findLastIndex(row => row.id <= maxEntryId) + 1
      const items: Array<EntryRecord> = []
      let i = end - 1
      while (i >= 0 && entries[i].id >= minEntryId && items.length < limit) {items.push(entries[i--])}
      return i >= 0 && entries[i].id >= minEntryId ? { items, next: { transcript: i + 1 } } : { items }
    }
  }

  async contextTokens(root: Conversation) {
    const length = this.entries.length
    if (this.measured?.length === length) {return this.measured.tokens}
    const { tokens } = estimateContextTokens((await root.context(context)).messages.map(withUsage))
    if (length === this.entries.length) {this.measured = { length, tokens }}
    return tokens
  }

  originalReply(id: string) {
    if (this.messages.some(message => message.role === 'assistant' && message.originalReplyId === id)) {return this.originals.get(id)}
  }

  async load(root: Conversation) {
    let cursor
    do {
      const page = await root.entries({ order: 'ascending' }, 256, cursor, context)
      for (const entry of page.items) {this.append(entry)}
      cursor = page.next
    } while (cursor)
  }

  append(entry: EntryRecord) {
    if ((this.entries.at(-1)?.id ?? -1) >= entry.id) {return}
    this.entries.push(entry)
    const raw = entry.model?.[0] as AgentMessage | undefined
    let message = raw
    if (original.is(entry)) {this.originals.set(entry.data.id, entry.data.text); return}
    if (notice.is(entry)) {
      const { text, timestamp } = entry.data
      message = { role: 'custom', customType: 'bangent_follow_up', display: true, content: text, timestamp }
    }
    if (terminal.is(entry)) {message = entry.data}
    if (entry.kind === 'bangent.import' && isMessage(entry.data)) {message = entry.data}
    if (input.is(entry) && raw?.role === 'user') {
      const { text, bangentChange } = entry.data
      message = { role: 'user', timestamp: raw.timestamp, content: text, ...(bangentChange && { bangentChange }) }
    }
    if (raw && CompactionEntry.is(entry)) {message = { role: 'compactionSummary', timestamp: raw.timestamp, summary: textOf(raw), tokensBefore: 0 }}
    if (!message) {return}
    if (message.role === 'assistant' && message.usage) {
      const spend = tokens(message.usage)
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'total'] as const) {this.stats.tokens[key] += spend[key]}
      this.stats.cost += message.usage.cost.total
    }
    if (!message || message.role === 'system') {return}
    message = visible(message)
    if (!message) {return}
    if (message.role === 'assistant' && message.stopReason === 'stop' && !message.bangentView && !message.content.some(part => part.type === 'toolCall')) {
      const text = textOf(message)
      if (standaloneProgram(text)?.collection) {
        const originalReplyId = `${message.timestamp.toString(16).padStart(19, '0')}-${entry.id.toString(16).padStart(16, '0')}`
        this.originals.set(originalReplyId, text)
        message = { ...message, content: [{ type: 'text', text: listNotice }], originalReplyId }
      }
    }
    const row = { type: 'message', id: String(entry.id), parentId: this.branch.at(-1)?.id ?? null, timestamp: new Date(message.timestamp).toISOString(), message }
    if (!sessionEntry(row)) {return}
    this.branch.push(row)
    if (message.role === 'assistant' && (message.bangentView || message.bangentProposal) || this.answer && message.role === 'user') {
      this.answer = branchAnswer(this.branch)
    }
    if (message.role === 'user') {message = { role: 'user', content: textOf(message), timestamp: message.timestamp }}
    this.messages.push(message)
    return message
  }

  shared(title: string): SharedSession {
    const messages: SharedSession['messages'] = []
    for (const message of this.messages) {
      if (message.role === 'user' || (message.role === 'assistant' && message.stopReason === 'stop')) {
        const text = textOf(message)
        if (text.trim()) {messages.push({ role: message.role, text })}
      }
    }
    return { title, messages }
  }
}
