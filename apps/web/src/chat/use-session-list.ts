import type { SessionListEntry, SessionListEvent } from '@bangent/sdk'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { warn } from '../warn'

function applyListEvent(rows: ReadonlyArray<SessionListEntry>, event: SessionListEvent): ReadonlyArray<SessionListEntry> {
  if (event.type === 'snapshot') {return event.sessions}
  if (event.type === 'remove') {return rows.filter((row) => row.id !== event.id)}
  const next = event.session
  const index = rows.findIndex((row) => row.id === next.id)
  if (rows[index]?.updatedAt === next.updatedAt) {return rows.map((row, at) => at === index ? next : row)}
  return [next, ...rows.filter((row) => row.id !== next.id)].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** The rail follows row changes independently of which transcript is open. */
export function useSessionList(enabled: boolean) {
  const [sessions, setSessions] = useState<ReadonlyArray<SessionListEntry>>([])
  const [loading, setLoading] = useState(true)
  const [titles, setTitles] = useState<Record<string, { title: string; token: symbol }>>({})
  const rename = async (id: string, title: string) => {
    const token = Symbol()
    setTitles((current) => ({ ...current, [id]: { token, title: title.trim() || 'Untitled' } }))
    try {
      const saved = await api.sessions.rename(id, title)
      setSessions((rows) => rows.map((row) => row.id === id ? { ...row, title: saved.title } : row))
    } finally {
      setTitles((current) => {
        if (current[id]?.token !== token) {return current}
        const { [id]: _done, ...rest } = current
        return rest
      })
    }
  }
  useEffect(() => {
    if (!enabled) {return}
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const follow = async () => {
      try {
        for await (const event of api.sessions.watchList({ signal: abort.signal })) {
          if (abort.signal.aborted) {return}
          setSessions((rows) => applyListEvent(rows, event))
          if (event.type === 'snapshot') {setLoading(false)}
        }
      } catch (error) {
        if (!abort.signal.aborted) {warn('Watching sessions failed', error)}
      }
      if (!abort.signal.aborted) {timer = setTimeout(() => void follow(), 1000)}
    }
    void follow()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [enabled])
  return { loading, sessions: sessions.map((row) => titles[row.id] ? { ...row, title: titles[row.id].title } : row), rename }
}
