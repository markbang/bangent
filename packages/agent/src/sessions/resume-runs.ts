import type { SessionHosts } from '../pi/hosts'
import type { SessionStore } from './session-store'

/** A run older than this when the server starts is not picked up: nobody is waiting on it any more. */
const staleAfterMs = 24 * 60 * 60_000

/**
 * Keeps the database's record of runs in flight, and picks up every run the previous server stopped in the middle of (ADR 0020).
 * Resolves once each one runs again or is let go; a session that cannot be picked up is logged and left as it is.
 */
export async function resumeInterruptedRuns({ store, hosts, log = (line) => process.stdout.write(`${line}\n`), now = Date.now() }: { store: SessionStore; hosts: SessionHosts; log?: (line: string) => void; now?: number }): Promise<void> {
  const inFlight = store.runsInFlight()
  hosts.onRun((id, running, result) => store.markRun(id, running, result))
  for (const run of inFlight) {
    if (now - run.startedAt > staleAfterMs) {
      store.markRun(run.id, false)
      log(`bangent: not picking up the run of ${run.id}: it started more than a day ago`)
      continue
    }
    try {
      const live = await hosts.ensure(run.id, { cwd: run.cwd, followUps: store.followUps, brief: store.projectBrief(run.id, run.cwd), ...(run.piSessionFile && { sessionFile: run.piSessionFile }) })
      if (live.sessionFile && live.sessionFile !== run.piSessionFile) {store.setPiSessionFile(run.id, live.sessionFile)}
      if (await live.resume()) {log(`bangent: picked up the run a restart interrupted in ${run.id}`)}
      else {store.markRun(run.id, false)}
    } catch (error) {
      store.markRun(run.id, false)
      log(`bangent: could not pick up the run of ${run.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
