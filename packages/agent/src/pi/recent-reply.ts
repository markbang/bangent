import { buildSessionContext, parseSessionEntries } from '@earendil-works/pi-coding-agent'

const tailBytes = 128 * 1024
const replyLimit = 1000

/** Read only the active Pi branch. Never forward prompts, thinking, tool results or partial answers. */
export async function recentReplies(path: string, redact: (text: string) => string) {
  const replies: Array<{ at: number; text: string }> = []
  if (!path.endsWith('.jsonl')) {return replies}
  try {
    const file = Bun.file(path)
    const size = file.size
    const start = Math.max(0, size - tailBytes)
    const text = await file.slice(start, size).text()
    if (start && !text.includes('\n')) {return replies}
    const tail = start ? text.slice(text.indexOf('\n') + 1) : text
    const entries = parseSessionEntries(tail).filter(entry => entry.type !== 'session')
    // A malformed parent cycle must not trap Pi's branch traversal.
    const ids = new Set<string>()
    for (const entry of [...entries].reverse()) {
      if (!entry.id || ids.has(entry.id)) {return replies}
      ids.add(entry.id)
      if (entry.parentId && ids.has(entry.parentId)) {return replies}
    }
    const { messages } = buildSessionContext(entries)
    let remaining = replyLimit
    for (const message of messages.reverse()) {
      if (message.role !== 'assistant' || message.stopReason !== 'stop') {continue}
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
