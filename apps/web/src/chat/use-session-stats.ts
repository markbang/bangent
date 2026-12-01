import type { SessionStats } from '@bangent/protocol'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { warn } from '../warn'

/** Pi's usage, read when the session opens and again whenever a run or compaction finishes. */
export function useSessionStats(sessionId: string | undefined, ready: boolean, running: boolean, compacting: boolean, model: string | undefined): SessionStats | undefined {
  const [stats, setStats] = useState<{ sessionId: string; stats?: SessionStats }>()
  useEffect(() => {
    if (sessionId === undefined || !ready || running) {return}
    const abort = new AbortController()
    api.sessions
      .stats(sessionId, { signal: abort.signal })
      .then((answer) => {
        if (!abort.signal.aborted) {setStats({ sessionId, stats: answer })}
      })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) {warn('Reading session stats failed', error)}
      })
    return () => abort.abort()
  }, [sessionId, ready, running, compacting, model])
  if (stats === undefined || sessionId === undefined || stats.sessionId !== sessionId) {return undefined}
  return stats.stats
}
