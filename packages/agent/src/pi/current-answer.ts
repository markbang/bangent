import { answerEditText, answerValueText, parseViewProgram, validCollection } from '@bangent/protocol'
import type { AnswerAction, AnswerBase, AnswerChange, AnswerEdit, AnswerProposal, CurrentAnswer } from '@bangent/protocol'
import type { SessionEntry } from '@earendil-works/pi-coding-agent'

export const maxPromptLength = 200_000

/** Stored on the very same Pi user message as its readable text, never on preflight. */
export type AnswerWrite = AnswerEdit & {
  requestId: string
  fingerprint: string
  action: 'edit' | 'accept' | 'undo'
  next: string
}

type Candidate = {
  id?: unknown; revision?: unknown; changes?: unknown; name?: unknown; value?: unknown; action?: unknown
  requestId?: unknown; proposalId?: unknown; undoId?: unknown; change?: unknown; fingerprint?: unknown
  next?: unknown; version?: unknown; program?: unknown; detached?: unknown
}

function object(value: unknown): value is Candidate {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function scalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number'
}

function change(value: unknown): value is AnswerChange {
  return object(value) && Object.keys(value).length === 2 && typeof value.name === 'string' && (scalar(value.value) || validCollection(value.value))
}

function base(value: unknown): value is AnswerBase & Candidate {
  return object(value) && typeof value.id === 'string' && !!value.id && typeof value.revision === 'string' && !!value.revision
}

function edit(value: unknown): value is AnswerEdit & Candidate {
  return base(value) && Array.isArray(value.changes) && value.changes.length > 0 && value.changes.length <= 24 && value.changes.every(change)
}

export function isAnswerEdit(value: unknown): value is AnswerEdit {
  return edit(value) && Object.keys(value).length === 3
}

export function isAnswerAction(value: unknown): value is AnswerAction {
  return base(value) && Object.keys(value).length === 5 && typeof value.requestId === 'string' && (
    value.action === 'accept' && typeof value.proposalId === 'string' || value.action === 'undo' && typeof value.undoId === 'string'
  )
}

function write(value: unknown): value is AnswerWrite {
  return edit(value) && typeof value.requestId === 'string' && typeof value.fingerprint === 'string' && typeof value.next === 'string' &&
    (value.action === 'edit' || value.action === 'accept' || value.action === 'undo')
}

export function savedWrite(entry: SessionEntry) {
  if (entry.type !== 'message' || entry.message.role !== 'user') {return}
  const message = entry.message
  return 'bangentChange' in message && write(message.bangentChange) ? message.bangentChange : undefined
}

export function isProposal(value: unknown): value is AnswerProposal {
  return base(value) && Object.keys(value).length === 4 && typeof value.proposalId === 'string' && change(value.change) && scalar(value.change.value)
}

export function fingerprint(...parts: Array<unknown>) {
  return new Bun.CryptoHasher('sha256').update(JSON.stringify(parts)).digest('base64url')
}

/** Pi forks copy entries verbatim. The public baseline must still be specific to this file. */
export function scoped<T extends AnswerBase>(session: string, answer: T): T {
  return { ...answer, revision: fingerprint(session, answer.revision) }
}

function apply(current: CurrentAnswer, update: AnswerWrite): CurrentAnswer | undefined {
  if (current.id !== update.id || current.revision !== update.revision || !answerEditText(current, update.changes)) {return}
  const values = new Map(current.values.map(item => [item.name, item.value]))
  const first = update.changes[0]
  const before = values.get(first.name)
  if (before === undefined) {return}
  let undo = current.undo
  if (update.action === 'accept') {
    if (update.changes.length !== 1 || current.proposal?.change.name !== first.name || current.proposal.change.value !== first.value) {return}
    undo = { undoId: update.next, change: { name: first.name, value: before } }
  } else if (update.action === 'undo') {
    if (update.changes.length !== 1 || undo?.change.name !== first.name || undo.change.value !== first.value) {return}
    undo = undefined
  } else if (update.changes.some(item => item.name === undo?.change.name)) {undo = undefined}
  for (const { name, value } of update.changes) {values.set(name, value)}
  return {
    id: current.id, revision: update.next, program: current.program, values: Array.from(values, ([name, value]) => ({ name, value })),
    ...(undo && { undo }),
  }
}

/** Read the active branch, including entries hidden by compaction. A damaged latest draft must not revive an old one. */
export function branchAnswer(entries: Array<SessionEntry>, audience: 'owner' | 'model' = 'owner'): CurrentAnswer | undefined {
  let start = entries.length
  let detached = false
  let collection: 'untouched' | 'sending' | 'saved' = 'untouched'
  let current: CurrentAnswer | undefined
  while (start > 0) {
    const entry = entries[--start]
    if (entry.type !== 'message' || entry.message.role !== 'assistant' || !('bangentView' in entry.message)) {continue}
    const view = entry.message.bangentView
    if (object(view) && view.detached === true) {continue}
    if (entry.message.stopReason !== 'stop' || !object(view) || view.version !== 2 || typeof view.id !== 'string' || !view.id || typeof view.program !== 'string') {return}
    if (!entry.message.content.some(part => part.type === 'text' && part.text.trim()) || entry.message.content.some(part => part.type === 'toolCall')) {return}
    const fields = parseViewProgram(view.program, 'rich')?.fields
    if (!fields || new Set(fields.map(field => field.label.trim())).size !== fields.length) {return}
    current = { id: view.id, revision: view.id, program: view.program, values: fields.map(({ name, initial: value }) => ({ name, value })) }
    break
  }
  if (!current) {return}
  for (const entry of entries.slice(start + 1)) {
    if (entry.type !== 'message') {continue}
    const { message } = entry
    if (message.role === 'user') {
      if (collection === 'sending') {collection = 'saved'}
      if ('bangentChange' in message) {
        const update = savedWrite(entry)
        if (update?.changes.some(item => Array.isArray(item.value))) {collection = 'sending'}
        current = update && apply(current, update)
        if (!current) {return}
        detached = false
      } else {delete current.proposal}
    } else if (message.role === 'assistant' && 'bangentView' in message) {
      // An independent local view or broken new draft cannot inherit old facts or accept changes on their behalf.
      if (current.revision === current.id) {return}
      detached = true
      delete current.proposal
    } else if (!detached && message.role === 'assistant' && message.stopReason === 'stop' && 'bangentProposal' in message &&
      message.content.some(part => part.type === 'text' && part.text.trim()) && !message.content.some(part => part.type === 'toolCall')) {
      const proposal = message.bangentProposal
      if (isProposal(proposal) && proposal.id === current.id && proposal.revision === current.revision && answerEditText(current, [proposal.change])) {
        current.proposal = { proposalId: proposal.proposalId, change: proposal.change }
      }
    }
  }
  if (audience === 'model') {
    if (detached) {return}
    // An untouched collection is not a fact; its full snapshot already appears in the submitting message.
    if (collection !== 'saved') {current.values = current.values.filter(item => !Array.isArray(item.value))}
  }
  return current
}

export function answerFacts(entries: Array<SessionEntry>) {
  const answer = branchAnswer(entries, 'model')
  if (!answer) {return ''}
  const labels = new Map(parseViewProgram(answer.program, 'rich')?.fields.map(field => [field.name, field.label]))
  return answer.values.map(({ name, value }) => answerValueText(labels.get(name) ?? name, value)).join('\n')
}

export function replacement(source: string, answer: CurrentAnswer | undefined): AnswerProposal | undefined {
  if (!answer || source.length > 4096 || !/^Replace\(.*\)$/.test(source)) {return}
  let args: unknown
  try {args = JSON.parse(`[${source.slice(8, -1)}]`)} catch {return}
  if (!Array.isArray(args) || args.length !== 2) {return}
  const label: unknown = args[0]
  const value: unknown = args[1]
  const view = parseViewProgram(answer.program, 'rich')
  if (!view || view.capability === 'collections' || (view.capability === 'scalar' && source.length > 512)) {return}
  const fields = view.fields.filter(field => field.label === label)
  if (fields.length !== 1 || !scalar(value)) {return}
  const item = { name: fields[0].name, value }
  if (!answerEditText(answer, [item])) {return}
  return { id: answer.id, revision: answer.revision, proposalId: crypto.randomUUID(), change: item }
}
