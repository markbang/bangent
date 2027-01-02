import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import type { Conversation, EntryDraft, EntryRecord } from '@earendil-works/pi-durable'
import type { ModelRef } from '@bangent/protocol'
import type { SessionEntry } from '@earendil-works/pi-coding-agent'
import { savedWrite } from '../src/pi/current-answer'
import { ClientError } from './contracts'
import { Chat, initial, isMessage, sessionEntry, terminalEntry, textOf, withUsage } from './transcript'
import type { Saved, Transcript } from './transcript';

type State = { model: ModelRef; thinkingLevel?: string }
type Archive = { version: 1; entries: Array<object>; saved: Saved; state: State }
type Parsed = Archive & { entries: Array<EntryRecord> }
const invalid = () => new ClientError('invalid-archive')

export function points(history: Transcript) {
  return history.messages.flatMap((message, index) => message.role === 'user' ? [{ entryId: history.branch[index].id, text: textOf(message) }] : [])
}

export function archive(history: Transcript, saved: Saved, state: State, branch: boolean, entryId?: string): Archive {
  const point = entryId && points(history).find(item => item.entryId === entryId)
  if (entryId !== undefined && !point) {throw new ClientError('invalid-fork-point', 409)}
  const entries = point ? history.entries.filter(entry => entry.id < Number(point.entryId)) : history.entries
  const { draft, receipts, schedules, zone } = saved
  const chat = branch ? { ...initial(), draft: point ? point.text : '' } : { draft, receipts, schedules, ...(zone && { zone }) }
  return { version: 1, entries, state, saved: chat }
}

function activeBranch(jsonl: string) {
  const rows: Array<SessionEntry> = []
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) {continue}
    const entry: unknown = JSON.parse(line)
    if (!entry || typeof entry !== 'object' || !('type' in entry)) {throw invalid()}
    if (entry.type === 'session') {continue}
    if (!sessionEntry(entry)) {throw invalid()}
    rows.push(entry)
  }
  const leaf = rows.at(-1)
  if (!leaf || !('parentId' in leaf)) {return rows}
  const nodes = new Map(rows.map(row => [row.id, row]))
  const branch: Array<SessionEntry> = []
  let entry: SessionEntry | undefined = leaf
  while (entry) {
    if (!nodes.delete(entry.id)) {throw invalid()}
    branch.push(entry)
    if (!entry.parentId) {break}
    entry = nodes.get(entry.parentId)
    if (!entry) {throw invalid()}
  }
  return branch.reverse()
}

// JSONL entries are JSON by construction; Pi's SDK message interfaces do not have index signatures.
function importedMessage(entry: SessionEntry): entry is Extract<SessionEntry, { type: 'message' }> & { message: Record<string, Exclude<EntryDraft['data'], undefined>> } {
  return entry.type === 'message' && isMessage(entry.message)
}

function migrate(jsonl: string, saved: Saved) {
  const entries: Array<EntryDraft> = []
  for (const entry of activeBranch(jsonl)) {
    if (entry.type === 'custom' && entry.customType === 'bangent_original_reply') {
      const value = entry.data
      if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && 'text' in value && typeof value.text === 'string') {
        entries.push({ kind: 'bangent.original', data: { id: value.id, text: value.text } })
      }
    }
    if (entry.type === 'custom' && entry.customType === 'bangent_prompt') {
      const value = entry.data
      if (value && typeof value === 'object' && 'requestId' in value && typeof value.requestId === 'string' && 'disposition' in value &&
          (value.disposition === 'started' || value.disposition === 'queued' || value.disposition === 'handled')) {
        saved.receipts.push({ id: value.requestId, disposition: value.disposition, kind: 'prompt' })
      }
    }
    if (entry.type === 'compaction' || entry.type === 'branch_summary') {
      const timestamp = Date.parse(entry.timestamp) || 0
      const summary = entry.summary
      entries.push({ kind: 'bangent.import', data: { role: entry.type === 'compaction' ? 'compactionSummary' : 'branchSummary', timestamp, summary, tokensBefore: 0 },
        model: [{ role: 'user', timestamp, content: `Earlier conversation summary: ${summary}` }] })
    }
    if (!importedMessage(entry)) {continue}
    const message = entry.message
    if (message.role === 'bashExecution') {entries.push(terminalEntry(message)); continue}
    if (message.role !== 'assistant' && message.role !== 'user' && message.role !== 'toolResult') {continue}
    const change = savedWrite(entry)
    if (change) {saved.receipts.push({ id: change.requestId, disposition: 'started', kind: change.action === 'edit' ? 'prompt' : 'answer', fingerprint: change.fingerprint })}
    const plain = { ...message }
    if ('bangentView' in plain) {delete plain.bangentView}
    if ('bangentProposal' in plain) {delete plain.bangentProposal}
    if ('bangentChange' in plain) {delete plain.bangentChange}
    if ('originalReplyId' in plain) {delete plain.originalReplyId}
    entries.push({ kind: 'bangent.import', data: message, model: [plain] })
  }
  return entries
}

function isArchive(data: unknown): data is Parsed {
  return !!data && typeof data === 'object' && 'version' in data && data.version === 1 && 'entries' in data && Array.isArray(data.entries) &&
    data.entries.every((row: unknown) => !!row && typeof row === 'object' && 'kind' in row && typeof row.kind === 'string' && 'id' in row && typeof row.id === 'number') &&
    'saved' in data && !!data.saved && typeof data.saved === 'object' && 'state' in data
}

export async function importArchive(root: Conversation, data: unknown) {
  if (!data || typeof data !== 'object') {throw invalid()}
  let saved: Saved
  let state: State | undefined
  let rows: Array<EntryRecord | EntryDraft>
  if ('jsonl' in data && typeof data.jsonl === 'string') {
    saved = initial()
    if ('draft' in data && data.draft !== undefined) {
      if (typeof data.draft !== 'string') {throw invalid()}
      saved.draft = data.draft
    }
    rows = migrate(data.jsonl, saved)
  } else if (isArchive(data)) {
    ;({ saved, entries: rows, state } = data)
  } else {throw invalid()}
  if (typeof saved.draft !== 'string' || saved.draft.length > 100_000 || !Array.isArray(saved.receipts) || !Array.isArray(saved.schedules) ||
      saved.schedules.length > 32 || saved.pending || saved.editor || saved.terminal) {throw invalid()}
  const entries: Array<EntryRecord> = []
  await root.commit(async tx => {
    const chat = await tx.doc(Chat, root.id)
    Object.assign(chat, saved)
    const ids = new Map<number, EntryRecord['id']>()
    function resolve(id: EntryRecord['id']) {
      const mapped = ids.get(id)
      if (mapped === undefined) {throw invalid()}
      return mapped
    }
    for (const row of rows) {
      const { kind, model, data, head, edits } = row
      const entry = await tx.appendEntry(root.id, {
        kind, ...(model && { model: model.map(withUsage) }), ...(data !== undefined && { data }),
        ...(head !== undefined && { head: head === 'self' || 'id' in row && head === row.id ? 'self' : resolve(head) }),
        ...(edits && { edits: edits.map(edit => ({ ...edit, target: resolve(edit.target) })) }),
      })
      entries.push(entry)
      if ('id' in row && typeof row.id === 'number') {ids.set(row.id, entry.id)}
    }
  }, context)
  return { state, entries }
}
