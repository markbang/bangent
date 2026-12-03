import type { FileEntry } from '@earendil-works/pi-coding-agent'

type PiUsage = Extract<FileEntry, { type: 'usage' }>['usage']

/** One model call Pi recorded in a session file, as the usage table stores it. */
export type UsageRecord = {
  /** `<entry id>@<entry timestamp>`: a fork copies the entry with both, so the call keeps one id across sessions. */
  id: string
  /** `reply`, `tool`, `compaction`, `branch-summary`, or the kind of a usage entry an extension wrote. */
  kind: string
  provider: string
  model: string
  at: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
}

const unknown = 'unknown'

/**
 * Every model call in Pi's entries, counted as `getSessionStats()` counts them: assistant replies, tool results and summaries
 * that carry usage, and usage entries. A summary or tool result names no model; it is put down to the model in use at the time.
 */
export function usageOf(entries: ReadonlyArray<FileEntry>): Array<UsageRecord> {
  const records: Array<UsageRecord> = []
  let current = { provider: unknown, model: unknown }
  const add = (entry: Extract<FileEntry, { id: string }>, kind: string, usage: PiUsage | undefined, at: number, model = current) => {
    if (!usage) {return}
    const cost = usage.cost?.total ?? 0
    if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0 && cost === 0) {return}
    records.push({ id: `${entry.id}@${entry.timestamp}`, kind, ...model, at, input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, cost })
  }
  for (const entry of entries) {
    if (entry.type === 'session') {continue}
    const at = Date.parse(entry.timestamp)
    if (entry.type === 'model_change') {current = { provider: entry.provider, model: entry.modelId }}
    else if (entry.type === 'usage') {add(entry, entry.kind, entry.usage, at, { provider: entry.provider, model: entry.model })}
    else if (entry.type === 'compaction') {add(entry, 'compaction', entry.usage, at)}
    else if (entry.type === 'branch_summary') {add(entry, 'branch-summary', entry.usage, at)}
    else if (entry.type === 'message') {
      const message = entry.message
      if (message.role === 'assistant') {
        current = { provider: message.provider || unknown, model: message.model || unknown }
        add(entry, 'reply', message.usage, message.timestamp)
      } else if (message.role === 'toolResult' && 'usage' in message) {
        add(entry, 'tool', message.usage, message.timestamp)
      }
    }
  }
  return records
}
