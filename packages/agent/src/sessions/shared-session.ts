import { interactiveAnswer, interactiveParts, wantsInteractiveReply } from '@bangent/protocol'
import type { SessionView, SharedSession } from '@bangent/protocol'
import { makeSessionTitle } from '@bangent/internal/title'
import { buildSessionContext, migrateSessionEntries, parseSessionEntries } from '@earendil-works/pi-coding-agent'
import { listNoticeFor } from '../pi/printed-program'
import { existsSync, readFileSync } from 'node:fs'

const attachmentNotePrefix = '[Attached file '
const attachmentNoteSuffix = / \(([A-Za-z0-9!#$&^_.+-]{1,127}\/[A-Za-z0-9!#$&^_.+-]{1,127}), (\d+) bytes\)\]$/
const absolutePathSeparator = /: (?:\/|[A-Za-z]:\\)/
const sessionIdPattern = /^[A-Za-z0-9_-]{1,80}$/
const attachmentIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type ParsedAttachmentNote = {
  filename: string
  path: string
  mediaType: string
  size: string
}

type StrippedAttachmentNote = {
  raw: string
  note: ParsedAttachmentNote
}

export type SharedSessionOptions = {
  chinese?: boolean
  /** Server root directory where session attachments are stored (`<attachmentsRoot>/<sessionId>/<attachmentId>`). */
  attachmentsRoot?: string
  /** Checks whether `(sessionId, attachmentId)` is a real stored attachment record (handles migrated roots). */
  hasAttachment?: (sessionId: string, attachmentId: string) => boolean
}

const escapeRegExp = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)

const normalizeRoot = (root: string) => (root.endsWith('/') || root.endsWith('\\') ? root.slice(0, -1) : root)

const quotedMigratedPath = /: (?:\/|[A-Za-z]:\\)[^\s)\]"'`]*?[/\\]([A-Za-z0-9_-]{1,80})[/\\]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?= \([A-Za-z0-9!#$&^_.+-]{1,127}\/[A-Za-z0-9!#$&^_.+-]{1,127}, \d+ bytes\)\])/g
const bareMigratedPath = /(?<![A-Za-z0-9._/\\-])(?:\/|[A-Za-z]:\\)[^\s)\]"'`]*?[/\\]([A-Za-z0-9_-]{1,80})[/\\]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=$|[\s)\]"'`]|[.,;:!?](?=$|[\s)\]"'`]))/g

function parseAttachmentPathIds(path: string): { sessionId: string; attachmentId: string } | null {
  let rest: string
  if (path.startsWith('/')) {
    rest = path.slice(1)
  } else if (/^[A-Za-z]:\\/.test(path)) {
    rest = path.slice(3)
  } else {
    return null
  }
  const segments = rest.split(/[/\\]/)
  if (segments.length < 2 || segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null
  }
  const sessionId = segments.at(-2)
  const attachmentId = segments.at(-1)
  if (!sessionId || !attachmentId || !sessionIdPattern.test(sessionId) || !attachmentIdPattern.test(attachmentId)) {return null}
  return { sessionId, attachmentId }
}

function isServerAttachmentPath(path: string, options?: SharedSessionOptions): boolean {
  const root = options?.attachmentsRoot ? normalizeRoot(options.attachmentsRoot) : ''
  if (root && path.startsWith(root)) {
    const rest = path.slice(root.length)
    if (rest.startsWith('/') || rest.startsWith('\\')) {
      const segments = rest.slice(1).split(/[/\\]/)
      if (segments.length === 2 && sessionIdPattern.test(segments[0]) && attachmentIdPattern.test(segments[1])) {
        return true
      }
    }
  }
  if (!options?.hasAttachment) {return false}
  const ids = parseAttachmentPathIds(path)
  return ids !== null && options.hasAttachment(ids.sessionId, ids.attachmentId)
}

function parseAttachmentNote(candidate: string, options?: SharedSessionOptions): ParsedAttachmentNote | null {
  if ((!options?.attachmentsRoot && !options?.hasAttachment) || !candidate.startsWith(attachmentNotePrefix) || candidate.includes('\n') || candidate.includes('\r')) {
    return null
  }
  const suffix = attachmentNoteSuffix.exec(candidate)
  if (!suffix) {return null}
  const body = candidate.slice(attachmentNotePrefix.length, suffix.index)
  // sanitizeFilename strips `/` and `\`, so `: /` (or `: C:\`) marks the boundary between filename and server path.
  const sep = body.search(absolutePathSeparator)
  if (sep <= 0) {return null}
  const filename = body.slice(0, sep)
  const path = body.slice(sep + 2)
  if (!filename || !isServerAttachmentPath(path, options)) {return null}
  return { filename, path, mediaType: suffix[1], size: suffix[2] }
}

function stripTrailingAttachmentNotes(raw: string, options?: SharedSessionOptions) {
  let text = raw
  const stripped: Array<StrippedAttachmentNote> = []
  for (;;) {
    const split = text.lastIndexOf('\n\n')
    const tail = split === -1 ? text : text.slice(split + 2)
    const note = parseAttachmentNote(tail, options)
    if (!note) {break}
    stripped.push({ raw: tail, note })
    text = split === -1 ? '' : text.slice(0, split)
    if (text === '') {break}
  }
  return { text, stripped }
}

function redactAttachmentPaths(
  text: string,
  stripped: ReadonlyArray<StrippedAttachmentNote>,
  options?: SharedSessionOptions,
): string {
  let next = text
  for (const { raw, note } of stripped) {
    if (next.includes(raw)) {
      next = next.replaceAll(raw, `[Attached file ${note.filename} (${note.mediaType}, ${note.size} bytes)]`)
    }
    // A model that quotes and truncates a user prompt mid-note (such as the fake model's 60-char echo)
    // can leave a partial server path at the end of the reply.
    const head = `${attachmentNotePrefix}${note.filename}: `
    const at = next.lastIndexOf(head)
    if (at !== -1 && raw.startsWith(next.slice(at))) {
      next = `${next.slice(0, at)}[Attached file ${note.filename}]`
    }
  }
  const uniquePaths = [...new Set(stripped.map((entry) => entry.note.path))].sort((a, b) => b.length - a.length)
  for (const path of uniquePaths) {
    if (next.includes(path)) {
      next = next.replaceAll(path, '[redacted]')
    }
  }
  if (options?.attachmentsRoot) {
    const escapedRoot = escapeRegExp(normalizeRoot(options.attachmentsRoot))
    const quotedRootPath = new RegExp(
      `: ${escapedRoot}[/\\\\][A-Za-z0-9_-]{1,80}[/\\\\][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?= \\([A-Za-z0-9!#$&^_.+-]{1,127}/[A-Za-z0-9!#$&^_.+-]{1,127}, \\d+ bytes\\)\\])`,
      'g',
    )
    next = next.replaceAll(quotedRootPath, '')
    const bareRootPath = new RegExp(
      `(?<![A-Za-z0-9._/\\\\-])${escapedRoot}(?:[/\\\\](?:[^\\s)\\]"\`']*[^\\s)\\]"\`'.,;:!?])?|(?=$|[\\s)\\]"\`']|[.,;:!?](?=$|[\\s)\\]"\`'])))`,
      'g',
    )
    next = next.replaceAll(bareRootPath, '[redacted]')
  }
  if (options?.hasAttachment) {
    const { hasAttachment } = options
    next = next.replaceAll(quotedMigratedPath, (match, sessionId: string, attachmentId: string) =>
      hasAttachment(sessionId, attachmentId) ? '' : match,
    )
    next = next.replaceAll(bareMigratedPath, (match, sessionId: string, attachmentId: string) =>
      hasAttachment(sessionId, attachmentId) ? '[redacted]' : match,
    )
  }
  return next
}

function savedMessages(file: string | null) {
  if (!file || !existsSync(file)) {return []}
  const entries = parseSessionEntries(readFileSync(file, 'utf8'))
  migrateSessionEntries(entries)
  return buildSessionContext(entries.filter((entry) => entry.type !== 'session')).messages
}

export function sharedSession(
  row: { title: string; title_manual: number; pi_session_file: string | null },
  live?: SessionView,
  options?: SharedSessionOptions,
): SharedSession {
  const source = live ? live.messages : savedMessages(row.pi_session_file)
  const collected: Array<{ role: 'user' | 'assistant'; text: string }> = []
  const strippedNotes: Array<StrippedAttachmentNote> = []
  let interactive = false
  for (const message of live?.streaming ? [...source, live.streaming] : source) {
    const { role } = message
    if (role !== 'user' && role !== 'assistant') {continue}
    const content = message.content
    const raw = typeof content === 'string' ? content : content.flatMap((block) => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n')
    if (role === 'user') {
      // Pi receives non-image attachments as trailing generated notes separated by `\n\n`.
      const { text, stripped } = stripTrailingAttachmentNotes(raw, options)
      strippedNotes.push(...stripped)
      interactive = wantsInteractiveReply(text)
      if (text.trim()) {collected.push({ role, text })}
    } else if ('originalReplyId' in message && message.originalReplyId) {
      collected.push({ role, text: listNoticeFor(options?.chinese) })
    } else if (raw.trim()) {
      const legacy = 'interactiveReply' in message ? message.interactiveReply === true : !('bangentView' in message) && interactive
      const reply = legacy ? interactiveParts(message.content)?.map(run => run.text).join('\n') ?? raw : raw
      collected.push({ role, text: legacy ? interactiveAnswer(reply) ?? reply : reply })
    }
  }
  const messages: SharedSession['messages'] = []
  for (const message of collected) {
    const text = redactAttachmentPaths(message.text, strippedNotes, options)
    if (text.trim()) {messages.push({ role: message.role, text })}
  }
  // An automatic owner title can be a filename or shell command. Derive the public one only from visible text.
  const title = row.title_manual ? row.title : makeSessionTitle(messages.find((message) => message.role === 'user')?.text ?? '') ?? 'Untitled'
  return { title, messages }
}
