import { useCallback, useEffect, useRef } from 'react'
import { saveSession, type SessionUpdate } from './sessions-client'

export const autosaveDelayMs = 150
/** Browsers cap keepalive request bodies at 64 KiB. */
const keepaliveLimit = 60_000

type Pending = { id: string; body: string; update: SessionUpdate }

/**
 * Saves `update` to the session `id` after a short debounce, only when it changed since the
 * last load or save. Saves run one at a time, in order. A pending save is flushed on session
 * switch, on unmount and on pagehide; `discard` drops it for a session that is going away.
 */
export function useSessionAutosave(id: string | undefined, update: SessionUpdate, enabled: boolean) {
  const saved = useRef(new Map<string, string>())
  const pending = useRef<Pending | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const chain = useRef<Promise<unknown>>(Promise.resolve())

  const flush = useCallback(() => {
    clearTimeout(timer.current)
    const next = pending.current
    pending.current = null
    if (next) {
      const keepalive = next.body.length < keepaliveLimit
      chain.current = chain.current
        .then(() => saveSession(next.id, next.update, { keepalive }))
        .catch((error: unknown) => console.warn(`Saving session ${next.id} failed`, error))
    }
    return chain.current
  }, [])

  const body = JSON.stringify(update)
  useEffect(() => {
    if (!enabled || id === undefined || saved.current.get(id) === body) return
    saved.current.set(id, body)
    pending.current = { id, body, update }
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, autosaveDelayMs)
  }, [id, body, enabled])

  useEffect(() => () => { void flush() }, [id, flush])

  useEffect(() => {
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [flush])

  const markLoaded = useCallback((loadedId: string, loaded: SessionUpdate) => {
    saved.current.set(loadedId, JSON.stringify(loaded))
  }, [])

  const discard = useCallback((discardedId: string) => {
    saved.current.delete(discardedId)
    if (pending.current?.id === discardedId) {
      clearTimeout(timer.current)
      pending.current = null
    }
  }, [])

  return { markLoaded, discard, flush }
}
