import { answerEditText, answerReaderHeader, parseViewProgram, paths, richViewsHeader } from '@bangent/protocol';
import type { AnswerAction, CurrentAnswer, PromptBody } from '@bangent/protocol';
import type { UserInput } from '@earendil-works/pi-durable'
import { isAnswerAction, isAnswerEdit, maxPromptLength } from '../src/pi/current-answer'
import { ClientError, sha256 } from './contracts';
import type { Computer } from './contracts';
import type { InputData, Receipt } from './transcript'

export function submissionId(id: unknown): string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {throw new ClientError('invalid-request-id')}
  return id
}

export function replay(receipts: Array<Receipt>, id: string, kind: Receipt['kind'], fingerprint?: string) {
  const previous = receipts.find(receipt => receipt.id === id)
  if (previous && (previous.kind !== kind || previous.fingerprint !== fingerprint)) {throw new ClientError('request-conflict', 409)}
  return previous
}

export async function prepare(headers: Headers, body: PromptBody | AnswerAction, action: boolean, receipts: Array<Receipt>, current?: CurrentAnswer) {
  const prompt: Partial<Omit<PromptBody, 'behavior'>> & { behavior?: string } = body
  const { text = '', behavior, attachments = [], draftBase, answerEdit } = prompt
  const edit = behavior === 'answerEdit'
  if (typeof text !== 'string' || (action && !isAnswerAction(body)) || edit && (!isAnswerEdit(answerEdit) || /^[!/]/.test(text.trimStart())) ||
      !edit && (answerEdit !== undefined || draftBase !== undefined || behavior !== undefined && behavior !== 'steer' && behavior !== 'followUp') ||
      draftBase !== undefined && (typeof draftBase !== 'string' || !/^[a-f0-9]{64}$/.test(draftBase)) ||
      text.length > maxPromptLength || !Array.isArray(attachments) || attachments.length > 20 ||
      attachments.some(id => typeof id !== 'string' || !id || id.length > 256) || !action && !edit && !text.trim() && !attachments.length) {
    throw new ClientError('invalid-body')
  }
  const kind = action ? 'answer' : 'prompt'
  const id = submissionId(body.requestId === undefined && !action && !edit ? crypto.randomUUID() : body.requestId)
  const data: InputData = { text, ...(attachments.length && { attachments }) }
  // Web and Android omit behavior for ordinary sends. Only answer changes require an idle conversation.
  const whenBusy = action || edit ? 'reject' : behavior === 'followUp' ? 'followUp' : 'steer'
  const receipt: Receipt = { id, kind, disposition: action ? 'handled' : 'started' }
  if (action || edit) {
    if (!headers.get(answerReaderHeader)) {throw new ClientError('not-owner', 403)}
    receipt.fingerprint = await sha256(JSON.stringify(body))
  }
  const previous = replay(receipts, id, kind, receipt.fingerprint)
  if (!previous && (action || edit)) {
    const change = action && isAnswerAction(body) ? body : undefined
    const base = change ?? answerEdit
    if (!base || !current || current.id !== base.id || current.revision !== base.revision ||
        !parseViewProgram(current.program, headers.get(richViewsHeader) === '1' ? 'rich' : 'collections')) {throw new ClientError('stale-answer', 409)}
    let changes = answerEdit?.changes
    if (change?.action === 'accept' && current.proposal?.proposalId === change.proposalId) {changes = [current.proposal.change]}
    if (change?.action === 'undo' && current.undo?.undoId === change.undoId) {changes = [current.undo.change]}
    const rendered = changes && answerEditText(current, changes)
    if (!rendered || !changes || !receipt.fingerprint) {throw new ClientError('stale-answer', 409)}
    data.text = [rendered, text].filter(Boolean).join('\n\n')
    data.bangentChange = { id: current.id, revision: current.revision, changes, action: change?.action ?? 'edit', next: crypto.randomUUID(), requestId: id, fingerprint: receipt.fingerprint }
  }
  return { data, receipt, previous, whenBusy } as const
}

export async function withAttachments(data: InputData, computer: Computer, sessionId: string, contentText = data.text): Promise<UserInput> {
  if (!data.attachments?.length) {return contentText}
  const content: Exclude<UserInput, string> = []
  if (contentText) {content.push({ type: 'text', text: contentText })}
  let bytes = 0
  for (const id of data.attachments) {
    const file = await computer.attachment(id, sessionId).catch(() => {throw new ClientError('attachment-not-found', 404)})
    bytes += file.data.byteLength
    if (bytes > 8_000_000) {throw new ClientError('attachments-too-large', 413)}
    const name = file.filename.replaceAll(/[\r\n\]]/g, '_')
    const label = `[Attached file ${name}: ${paths.attachment(sessionId, id)} (${file.mediaType}, ${file.data.length} bytes)]`
    data.text = [data.text, label].filter(Boolean).join('\n\n')
    if (/^image\/(png|jpeg|gif|webp)$/.test(file.mediaType)) {
      content.push({ type: 'image', mimeType: file.mediaType, data: file.data.toBase64() })
    } else {
      let text: string
      try {text = new TextDecoder('utf-8', { fatal: true }).decode(file.data)} catch {throw new ClientError('unsupported-attachment', 415)}
      if (text.length > maxPromptLength || text.includes('\0')) {throw new ClientError('unsupported-attachment', 415)}
      content.push({ type: 'text', text: `\nAttached data: ${JSON.stringify({ name, text })}` })
    }
  }
  return content
}
