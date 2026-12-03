import { migrateSessionEntries, parseSessionEntries } from '@earendil-works/pi-coding-agent'
import type { SessionHosts } from '../pi/hosts'
import { usageOf } from './entries'
import type { UsageStore } from './usage-store'

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Stores a session's model calls each time its Pi settles a run, ends a compaction or closes, and once for every session
 * written before usage was recorded. Both read the whole session file and add only calls not stored yet, so a run a restart cut short is counted when
 * the next one settles. Resolves when the older sessions have been read.
 */
export async function trackUsage({ usage, hosts, log = (line) => process.stdout.write(`${line}\n`) }: { usage: UsageStore; hosts: SessionHosts; log?: (line: string) => void }): Promise<void> {
  hosts.onSpent((id, live) => {
    try {
      usage.record(id, live.cwd, live.usage())
    } catch (error) {
      log(`bangent: could not record the usage of ${id}: ${message(error)}`)
    }
  })
  const pending = usage.pending()
  let read = 0
  for (const session of pending) {
    const file = Bun.file(session.file)
    try {
      if (await file.exists()) {
        const entries = parseSessionEntries(await file.text())
        migrateSessionEntries(entries)
        usage.record(session.id, session.cwd, usageOf(entries))
        read++
      }
      usage.settle(session.id)
    } catch (error) {
      log(`bangent: could not read the usage of ${session.id} from ${session.file}: ${message(error)}`)
    }
  }
  if (read > 0) {log(`bangent: recorded the usage of ${read} earlier session${read === 1 ? '' : 's'}`)}
}
