import { ApiError, applyRecord, createSessionView, parseCursor } from '@bangent/sdk';
import type { SessionSnapshot, SessionView } from '@bangent/sdk';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { api } from '../api'
import { warn } from '../warn'

export type SessionLoad =
  | { status: 'loading'; restarting?: boolean }
  | { status: 'missing' }
  | {
      status: 'ready'
      snapshot: SessionSnapshot
      view: SessionView
      connected: boolean
      restarting: boolean
      /** Pi's index of `view.messages[0]`: a page loaded before it is prepended here, so block ids stay absolute. */
      base: number
      /** The cursor of the page before `view`, or `null` once the whole transcript is loaded. */
      before: string | null
    }

const retryMs = 1000
const isAgentRestarting = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 503 && error.code === 'pi-unavailable'

/** A visited transcript outlives the page that showed it; a snapshot replaces it on the next visit. */
const history = new Map<string, { view: SessionView; base: number }>()

/** The Pi message index a history cursor names; `null` means the whole transcript is loaded. */
const startOf = (cursor: string | null) => (cursor === null ? 0 : (parseCursor(cursor)?.seq ?? 0))

/**
 * A session as the server keeps it: the snapshot, then every record after its cursor folded into the view. A dropped stream
 * reconnects from the last record it got; a cursor the server cannot continue, or a new Pi, starts again from a snapshot.
 * Updates reach React at most once a frame.
 */
export function useSession(sessionId: string | undefined, { onMoved }: { onMoved: (sessionId: string) => void }) {
  const [load, setLoad] = useState<SessionLoad>({ status: 'loading' })
  const generation = useRef(0)
  const notifyMoved = useEffectEvent(onMoved)
  const restart = useRef<() => void>(() => {})
  const loadEarlier = useRef<() => Promise<boolean>>(async () => false)

  useEffect(() => {
    if (sessionId === undefined) {return}
    const run = ++generation.current
    const abort = new AbortController()
    const live = () => run === generation.current && !abort.signal.aborted
    let view: SessionView = createSessionView()
    let snapshot: SessionSnapshot | undefined
    let cursor: string | null = null
    let base = 0
    let before: string | null = null
    let connected = false
    let restarting = false
    let frame = 0
    let wake: (() => void) | undefined

    const publish = () => {
      if (!live()) {return}
      if (!snapshot) {
        setLoad(restarting ? { status: 'loading', restarting: true } : { status: 'loading' })
        return
      }
      setLoad({ status: 'ready', snapshot, view, connected, restarting, base, before })
    }
    const schedule = () => {
      if (frame !== 0) {return}
      frame = requestAnimationFrame(() => {
        frame = 0
        publish()
      })
    }

    const fetchSnapshot = async () => {
      try {
        snapshot = await api.sessions.get(sessionId, { compact: true, signal: abort.signal })
      } catch (error) {
        if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
          if (live()) {setLoad({ status: 'missing' })}
          return false
        }
        throw error
      }
      restarting = false
      view = snapshot.view
      cursor = snapshot.cursor
      base = startOf(snapshot.history.before)
      before = snapshot.history.before
      publish()
      return true
    }

    const follow = async (): Promise<'reset' | 'moved' | 'dropped'> => {
      if (cursor === null) {return 'dropped'}
      for await (const { cursor: next, record } of api.sessions.events(sessionId, cursor, { compact: true, signal: abort.signal })) {
        if (!connected || restarting) {
          connected = true
          restarting = false
          schedule()
        }
        if (record.type === 'bangent_reset') {return 'reset'}
        if (record.type === 'bangent_moved') {
          notifyMoved(record.sessionId)
          return 'moved'
        }
        if (record.type === 'bangent_messages') {
          base = 0
          before = null
        }
        view = applyRecord(view, record)
        if (next !== undefined) {cursor = next}
        schedule()
      }
      return 'dropped'
    }

    const pause = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })

    restart.current = () => {
      cursor = null
      wake?.()
    }

    /** Loads the page before `view`, and reports whether the view grew: the reader retries only what failed. */
    loadEarlier.current = async () => {
      if (before === null || !live()) {return false}
      try {
        const requested = before
        const page = await api.sessions.history(sessionId, requested, { compact: true, signal: abort.signal })
        if (!live() || before !== requested) {return false}
        // Records may have arrived while the page was in flight: prepend to the view as it is now, and keep its ids absolute.
        view = { ...view, messages: [...page.messages, ...view.messages] }
        base = startOf(page.before)
        before = page.before
        publish()
        return true
      } catch (error) {
        if (!live()) {return false}
        if (error instanceof ApiError && error.status === 409) {restart.current()}
        else {warn('Loading earlier messages failed', error)}
        return false
      }
    }

    const onVisible = () => {
      if (document.visibilityState === 'visible') {wake?.()}
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)

    void (async () => {
      setLoad({ status: 'loading' })
      let fresh = true
      while (live()) {
        try {
          if (fresh || cursor === null) {
            if (!(await fetchSnapshot())) {return}
            fresh = false
          }
          const ended = await follow()
          if (ended === 'moved') {return}
          connected = false
          schedule()
          if (ended === 'reset') {cursor = null}
          else if (snapshot?.cursor === null) {await pause(60_000)}
          else {await pause(retryMs)}
        } catch (error) {
          if (!live()) {return}
          connected = false
          restarting = isAgentRestarting(error)
          if (restarting) {cursor = null}
          publish()
          if (error instanceof ApiError && error.status === 404) {return setLoad({ status: 'missing' })}
          await pause(retryMs)
        }
      }
    })()

    return () => {
      if (snapshot) {
        history.delete(sessionId)
        history.set(sessionId, { view, base })
        if (history.size > 8) {
          const oldest = history.keys().next()
          if (!oldest.done) {history.delete(oldest.value)}
        }
      }
      abort.abort()
      cancelAnimationFrame(frame)
      wake?.()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [sessionId])

  /** Reads the session again from a snapshot: after a trust decision, or a prompt that started its Pi. */
  const reload = useCallback(() => restart.current(), [])

  return { load, reload, loadEarlier, history: sessionId ? history.get(sessionId) : undefined }
}
