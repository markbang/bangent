import type { SessionView, SharedSession } from '@bangent/protocol'
import { makeSessionTitle } from '@bangent/internal/title'
import { buildSessionContext, migrateSessionEntries, parseSessionEntries } from '@earendil-works/pi-coding-agent'
import { existsSync, readFileSync } from 'node:fs'

function savedMessages(file: string | null) {
  if (!file || !existsSync(file)) {return []}
  const entries = parseSessionEntries(readFileSync(file, 'utf8'))
  migrateSessionEntries(entries)
  return buildSessionContext(entries.filter((entry) => entry.type !== 'session')).messages
}

export function sharedSession(row: { title: string; title_manual: number; pi_session_file: string | null }, live?: SessionView): SharedSession {
  const source = live ? live.messages : savedMessages(row.pi_session_file)
  const messages: SharedSession['messages'] = []
  for (const message of live?.streaming ? [...source, live.streaming] : source) {
    const { role } = message
    if (role !== 'user' && role !== 'assistant') {continue}
    const content = message.content
    const raw = typeof content === 'string' ? content : content.flatMap((block) => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n')
    // Pi receives non-image attachments as a generated suffix, including their private storage paths.
    const marker = raw.indexOf('[Attached file ')
    const text = marker === -1 ? raw : raw.slice(0, marker).trimEnd()
    if (text) {messages.push({ role, text })}
  }
  // An automatic owner title can be a filename or shell command. Derive the public one only from visible text.
  const title = row.title_manual ? row.title : makeSessionTitle(messages.find((message) => message.role === 'user')?.text ?? '') ?? 'Untitled'
  return { title, messages }
}
