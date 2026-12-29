import { buildSessionProjection, parseSessionEntries } from '@earendil-works/pi-coding-agent'

const tailBytes = 128 * 1024

/** Bounded, active-branch input for derived views. A missing or malformed chat must not block its peers. */
export async function recentEntries(path: string) {
  if (!path.endsWith('.jsonl')) {return []}
  try {
    const file = Bun.file(path)
    const size = file.size
    const start = Math.max(0, size - tailBytes)
    const text = await file.slice(start, size).text()
    if (start && !text.includes('\n')) {return []}
    const tail = start ? text.slice(text.indexOf('\n') + 1) : text
    const entries = parseSessionEntries(tail).filter(entry => entry.type !== 'session')
    // A malformed parent cycle must not trap Pi's branch traversal.
    const ids = new Set<string>()
    for (const entry of [...entries].reverse()) {
      if (!entry.id || ids.has(entry.id)) {return []}
      ids.add(entry.id)
      if (entry.parentId && ids.has(entry.parentId)) {return []}
    }
    return buildSessionProjection(entries).entries
  } catch {
    return []
  }
}

export async function recentMessages(path: string) {
  return (await recentEntries(path)).flatMap(entry => entry.messages)
}
