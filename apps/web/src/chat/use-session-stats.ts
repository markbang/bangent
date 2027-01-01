import type { SessionStats } from '@bangent/sdk'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { warn } from '../warn'
import { isAgentRestarting } from './agent-restart'
import type { SessionLoad } from './use-session'
import { whileVisible } from './while-visible'

const minIntervalMs = 2000

/** Merge bursts of completed messages into one trailing read, including changes during a slow request. */
export function useSessionStats(sessionId: string | undefined, load: SessionLoad) {
  const [stats, setStats] = useState<{ sessionId: string; stats: SessionStats }>()
  const invalidate = useRef<() => void>(undefined)
  const ready = load.status === 'ready' && load.snapshot.session.id === sessionId && load.snapshot.trust === undefined
  const revision = ready ? load.usageRevision : undefined
  const model = ready ? load.view.state.model : undefined
  const reconnecting = ready && load.reconnecting

  useEffect(() => {
    if (!sessionId || !ready) {return}
    let next = 0
    let pending = true
    return whileVisible(signal => {
      let dirty = false
      let busy = false
      let timer: ReturnType<typeof setTimeout>
      const read = async () => {
        dirty = false
        next = performance.now() + minIntervalMs
        try {
          const answer = await api.sessions.stats(sessionId, { signal })
          if (!signal.aborted) {
            pending = dirty
            setStats({ sessionId, stats: answer })
          }
        } catch (error) {
          if (!signal.aborted && !isAgentRestarting(error)) {warn('Reading session stats failed', error)}
        } finally {
          busy = false
          if (!signal.aborted && dirty) {schedule()}
        }
      }
      const schedule = () => {
        pending = true
        dirty = true
        if (busy) {return}
        busy = true
        timer = setTimeout(() => void read(), Math.max(0, next - performance.now()))
      }
      invalidate.current = schedule
      // Retry interrupted work. Otherwise let replay or the recovery snapshot signal a change.
      if (pending) {schedule()}
      signal.addEventListener('abort', () => {
        invalidate.current = undefined
        clearTimeout(timer)
      }, { once: true })
    })
  }, [sessionId, ready])
  useEffect(() => {
    if (!reconnecting) {invalidate.current?.()}
  }, [revision, model?.provider, model?.id, reconnecting])
  return stats?.sessionId === sessionId ? stats?.stats : undefined
}
