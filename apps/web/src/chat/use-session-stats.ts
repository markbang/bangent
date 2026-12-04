import type { SessionStats } from '@bangent/sdk'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { warn } from '../warn'
import { isAgentRestarting } from './agent-restart'

/** How often the readout follows a run, in milliseconds. */
const tick = 1000

/**
 * Pi's usage for the composer's readout: read when the session opens, every `tick` while a run or compaction is in flight, and
 * once more when it ends. Reading it neither waits for Pi nor interrupts it, so the numbers follow the run as it goes.
 */
export function useSessionStats(sessionId: string | undefined, ready: boolean, running: boolean, compacting: boolean, model: string | undefined) {
  const [stats, setStats] = useState<{ sessionId: string; stats?: SessionStats }>()
  useEffect(() => {
    if (sessionId === undefined || !ready) {return}
    const abort = new AbortController()
    const read = () =>
      api.sessions
        .stats(sessionId, { signal: abort.signal })
        .then((answer) => {
          if (!abort.signal.aborted) {setStats({ sessionId, stats: answer })}
        })
        .catch((error: unknown) => {
          if (!abort.signal.aborted && !isAgentRestarting(error)) {warn('Reading session stats failed', error)}
        })
    void read()
    if (!running && !compacting) {return () => abort.abort()}
    const timer = setInterval(() => void read(), tick)
    return () => {
      clearInterval(timer)
      abort.abort()
    }
  }, [sessionId, ready, running, compacting, model])
  if (stats === undefined || stats.sessionId !== sessionId) {return undefined}
  return stats.stats
}
