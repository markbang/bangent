import { buildSessionProjection, parseSessionEntries } from '@earendil-works/pi-coding-agent'

const tailBytes = 128 * 1024

/** An unreadable branch is distinct from a valid branch without recent messages. */
export async function recentEntries(path: string) {
  if (!path.endsWith('.jsonl')) {return []}
  try {
    const file = Bun.file(path)
    const size = file.size
    if (!size) {return}
    const start = Math.max(0, size - tailBytes)
    const bytes = await file.slice(start, size).bytes()
    if (bytes.byteLength !== size - start) {return}
    // A bounded tail can start inside a UTF-8 character. Drop the cut record before decoding.
    const offset = start ? bytes.indexOf(0x0a) + 1 : 0
    if (start && !offset) {return []}
    const tail = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset))
    // Pi tolerates malformed lines by skipping them. A skipped line may be the very reply we need.
    const parsed = parseSessionEntries(tail)
    if (parsed.length !== tail.split('\n').filter(line => line.trim()).length || (!start && !parsed.length)) {return}
    const entries = parsed.filter(entry => entry.type !== 'session')
    // A malformed parent cycle must not trap Pi's branch traversal.
    const ids = new Set<string>()
    for (const entry of [...entries].reverse()) {
      if (!entry.id || !entry.type || ids.has(entry.id)) {return}
      ids.add(entry.id)
      if (entry.parentId && ids.has(entry.parentId)) {return}
    }
    return buildSessionProjection(entries).entries
  } catch {
    return undefined
  }
}

export async function recentMessages(path: string) {
  return (await recentEntries(path) ?? []).flatMap(entry => entry.messages)
}
