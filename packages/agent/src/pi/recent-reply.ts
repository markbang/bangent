import type { ProjectBrief } from '../projects/project-brief'
import { recentEntries } from './recent-messages'

const replyLimit = 1000

export async function recentProjectReplies(store: ProjectBrief, id: string, redact: (text: string) => string, signal?: AbortSignal) {
  const sources = await recentProjectSources(store, id, redact, signal)
  return sources.map(chat => chat.replies.map(({ at, text }) => ({ source: `/s/${encodeURIComponent(chat.id)}`, at, text })))
}

export async function recentProjectSources(store: ProjectBrief, id: string, redact: (text: string) => string, signal?: AbortSignal) {
  const chats = store.recentChats(id)
  if (!chats.length) {return []}
  const replies = await Promise.all(chats.map(chat => recentReplies(chat.file, chat.createdAt, redact)))
  if (signal?.aborted) {return []}
  // Either chat can change visibility while the transcripts are read.
  const visible = new Map(store.recentChats(id).map(chat => [chat.id, chat]))
  return replies.flatMap((batch, index) => {
    const chat = visible.get(chats[index].id)
    if (!chat || chat.file !== chats[index].file) {return []}
    return [{ id: chat.id, title: chat.title, replies: batch }]
  })
}

/** Read only the active Pi branch. Never forward prompts, thinking, tool results or partial answers. */
async function recentReplies(path: string, createdAt: number, redact: (text: string) => string) {
  const replies: Array<{ at: number; entry: string; text: string }> = []
  try {
    const entries = await recentEntries(path)
    let remaining = replyLimit
    for (const { sourceEntry, messages } of entries.reverse()) {
      const message = messages[0]
      if (message?.role !== 'assistant' || message.stopReason !== 'stop' || message.timestamp < createdAt) {continue}
      const body = redact(message.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim())
      if (!body || !Number.isFinite(message.timestamp)) {continue}
      const half = Math.floor(remaining / 2)
      replies.push({ entry: sourceEntry.id, at: message.timestamp, text: body.length <= remaining ? body : `${body.slice(0, half)} … ${body.slice(-half)}` })
      remaining -= body.length
      if (remaining < 100 || replies.length === 3) {break}
    }
    return replies
  } catch {
    // Another chat can disappear or have an unreadable transcript. Never block this request on it.
    return []
  }
}
