import type { SessionListEntry, SessionListEvent } from '@bangent/sdk'
import { useEffect, useState } from 'react'
import { api } from '../api'

function applyListEvent(rows: readonly SessionListEntry[], event: SessionListEvent): readonly SessionListEntry[] {
  if (event.type === 'snapshot') return event.sessions
  if (event.type === 'remove') return rows.filter((row) => row.id !== event.id)
  const next = event.session
  const index = rows.findIndex((row) => row.id === next.id)
  if (rows[index]?.updatedAt === next.updatedAt) return rows.map((row, at) => at === index ? next : row)
  return [next, ...rows.filter((row) => row.id !== next.id)].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** The rail follows row changes independently of which transcript is open. */
export function useSessionList(enabled: boolean) {
  const [sessions, setSessions] = useState<readonly SessionListEntry[]>([])
  useEffect(() => {
    if (!enabled) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const follow = async () => {
      try {
        for await (const event of api.sessions.watchList({ signal: abort.signal })) {
          if (abort.signal.aborted) return
          setSessions((rows) => applyListEvent(rows, event))
        }
      } catch (error) {
        if (!abort.signal.aborted) console.warn('Watching sessions failed', error)
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void follow(), 1_000)
    }
    void follow()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [enabled])
  return sessions
}
