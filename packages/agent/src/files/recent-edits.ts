import { isPreviewPath } from '@bangent/protocol'
import type { RecentEdit } from '@bangent/protocol'
import { relative, resolve } from 'node:path'
import { recentMessages } from '../pi/recent-messages'
import type { OwnerSessions, SessionRow } from '../sessions/session-store'
import { ignoredDirectories } from './list-files'
import { previewable } from './preview'

async function changes(cwd: string, file: string) {
  const calls = new Map<string, { name: string; path: string }>()
  const edits: Array<{ path: string; at: number }> = []
  for (const message of await recentMessages(file)) {
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type !== 'toolCall' || (part.name !== 'write' && part.name !== 'edit')) {continue}
        const path = part.arguments?.path
        if (typeof path === 'string') {calls.set(part.id, { name: part.name, path })}
      }
    }
    if (message.role !== 'toolResult') {continue}
    const call = calls.get(message.toolCallId)
    calls.delete(message.toolCallId)
    if (!call || call.name !== message.toolName || message.isError !== false || !Number.isFinite(message.timestamp)) {continue}
    const path = relative(cwd, resolve(cwd, call.path.replace(/^@/, '')))
    if (isPreviewPath(path) && !path.split('/').some(segment => ignoredDirectories.has(segment))) {
      edits.push({ path, at: message.timestamp })
    }
  }
  return edits
}

export async function recentEdits(sessions: OwnerSessions, row: SessionRow): Promise<Array<RecentEdit>> {
  if (row.shared || row.archived) {return []}
  const chats = sessions.recentPrivateChats(row.cwd)
  // Pi copies the original tool calls and timestamps into forks and clones.
  const edits = await Promise.all(chats.map(async ({ sessionId, file, createdAt }) =>
    (await changes(row.cwd, file)).filter(edit => edit.at >= createdAt).map(edit => ({ ...edit, sessionId }))))
  const sources = new Map<string, string>()
  for (const { path, sessionId } of edits.flat().sort((a, b) => b.at - a.at)) {
    if (!sources.has(path)) {sources.set(path, sessionId)}
    if (sources.size === 32) {break}
  }
  if (!sources.size) {return []}
  const files = await previewable(row.cwd, [...sources.keys()])
  // A source or destination can be shared, moved or deleted while reading the filesystem.
  const current = sessions.get(row.id)
  if (!current || current.cwd !== row.cwd || current.shared || current.archived) {return []}
  const visible = sessions.recentPrivateChats(row.cwd)
  return files.flatMap(path => {
    const source = visible.find(chat => chat.sessionId === sources.get(path))
    return source ? [{ path, sessionId: source.sessionId, title: source.title }] : []
  }).slice(0, 4)
}
