import type { ProjectBrief } from '../projects/project-brief'
import { recentMessages } from './recent-messages'

const replyLimit = 1000

export async function recentProjectReplies(store: ProjectBrief, id: string, redact: (text: string) => string, signal?: AbortSignal) {
  const chats = store.recentChats(id)
  if (!chats.length) {return []}
  const replies = await Promise.all(chats.map(chat => recentReplies(chat.file, chat.createdAt, redact)))
  if (signal?.aborted) {return []}
  // Either chat can change visibility while the transcripts are read.
  const visible = new Map(store.recentChats(id).map(chat => [chat.id, chat.file]))
  return replies.flatMap((batch, index) => {
    const chat = chats[index]
    if (visible.get(chat.id) !== chat.file) {return []}
    const source = `/s/${encodeURIComponent(chat.id)}`
    return [batch.map(reply => ({ source, ...reply }))]
  })
}

/** Read only the active Pi branch. Never forward prompts, thinking, tool results or partial answers. */
async function recentReplies(path: string, createdAt: number, redact: (text: string) => string) {
  const replies: Array<{ at: number; text: string }> = []
  try {
    const messages = await recentMessages(path)
    let remaining = replyLimit
    for (const message of messages.reverse()) {
      if (message.role !== 'assistant' || message.stopReason !== 'stop' || message.timestamp < createdAt) {continue}
      const body = redact(message.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim())
      if (!body || !Number.isFinite(message.timestamp)) {continue}
      const half = Math.floor(remaining / 2)
      replies.push({ at: message.timestamp, text: body.length <= remaining ? body : `${body.slice(0, half)} … ${body.slice(-half)}` })
      remaining -= body.length
      if (remaining < 100 || replies.length === 3) {break}
    }
    return replies
  } catch {
    // Another chat can disappear or have an unreadable transcript. Never block this request on it.
    return []
  }
}
