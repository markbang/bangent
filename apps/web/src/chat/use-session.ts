import { ApiError, applyRecord, createSessionView, parseCursor } from '@bangent/sdk';
import type { SessionSnapshot, SessionView } from '@bangent/sdk';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { warn } from '../warn'
import { agentRetryMs, createRetryWaiter, isAgentRestarting } from './agent-restart'
import { combineAbortSignals } from './combine-abort-signals'

export type SessionLoad =
  | { status: 'loading'; restarting?: boolean }
  | { status: 'missing' }
  | {
      status: 'ready'
      snapshot: SessionSnapshot
      traceEpoch?: string
      view: SessionView
      connected: boolean
      restarting: boolean
      /** Pi's index of `view.messages[0]`: a page loaded before it is prepended here, so block ids stay absolute. */
      base: number
      /** The cursor of the page before `view`, or `null` once the whole transcript is loaded. */
      before: string | null
    }

const idleRetryMs = 60_000
const idleLoad: SessionLoad = { status: 'loading' }

/** A visited transcript outlives the page that showed it; a snapshot replaces it on the next visit. */
const history = new Map<string, { view: SessionView; base: number; traceEpoch: string | undefined }>()

/** The Pi message index a history cursor names; `null` means the whole transcript is loaded. */
const startOf = (cursor: string | null) => (cursor === null ? 0 : (parseCursor(cursor)?.seq ?? 0))

export type SessionSyncClient = Pick<typeof api.sessions, 'get' | 'events' | 'history'>

export interface SessionSyncController {
  start: () => Promise<void>
  restart: () => void
  loadEarlier: () => Promise<boolean>
  wake: () => void
  current: () => { snapshot: SessionSnapshot | undefined; view: SessionView; base: number; traceEpoch: string | undefined }
}

export function createSessionSync(options: {
  sessionId: string
  client?: SessionSyncClient
  signal: AbortSignal
  isLive?: () => boolean
  onLoad: (load: SessionLoad) => void
  onMoved: (sessionId: string) => void
  schedule?: (publish: () => void) => void
  wait?: (ms: number) => Promise<boolean>
  wake?: () => void
  onWarn?: (message: string, error: unknown) => void
  retryMs?: number
  idleMs?: number
}): SessionSyncController {
  const client = options.client ?? api.sessions
  const retryMs = options.retryMs ?? agentRetryMs
  const idleMs = options.idleMs ?? idleRetryMs
  const live = () => !options.signal.aborted && (options.isLive ? options.isLive() : true)
  const waiter = createRetryWaiter(options.signal)
  const wait = options.wait ?? waiter.wait
  const wake = options.wake ?? waiter.wake
  const logWarn = options.onWarn ?? warn

  let view: SessionView = createSessionView()
  let snapshot: SessionSnapshot | undefined
  let cursor: string | null = null
  let base = 0
  let before: string | null = null
  let connected = false
  let restarting = false
  let traceEpoch: string | undefined
  let stream: AbortController | undefined

  const publish = () => {
    if (!live()) {return}
    if (!snapshot) {
      options.onLoad(restarting ? { status: 'loading', restarting: true } : { status: 'loading' })
      return
    }
    options.onLoad({ status: 'ready', snapshot, view, connected, restarting, base, before, ...(traceEpoch !== undefined && { traceEpoch }) })
  }

  const schedule = () => {
    if (options.schedule) {options.schedule(publish)}
    else {publish()}
  }

  const restart = () => {
    cursor = null
    traceEpoch = undefined
    stream?.abort()
    publish()
    wake()
  }

  const fetchSnapshot = async () => {
    try {
      snapshot = await client.get(options.sessionId, { compact: true, signal: options.signal })
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
        if (live()) {options.onLoad({ status: 'missing' })}
        return false
      }
      throw error
    }
    restarting = false
    traceEpoch = snapshot.traceEpoch
    view = snapshot.view
    cursor = snapshot.cursor
    base = startOf(snapshot.history.before)
    before = snapshot.history.before
    publish()
    return true
  }

  const follow = async (): Promise<'reset' | 'moved' | 'dropped'> => {
    if (cursor === null) {return 'dropped'}
    const controller = new AbortController()
    stream = controller
    const { signal, dispose } = combineAbortSignals(controller.signal, options.signal)
    try {
      for await (const { cursor: next, record } of client.events(options.sessionId, cursor, { compact: true, signal })) {
        if (signal.aborted) {return 'dropped'}
        if (!connected || restarting) {
          connected = true
          restarting = false
          schedule()
        }
        if (record.type === 'bangent_reset') {traceEpoch = undefined; return 'reset'}
        if (record.type === 'bangent_moved') {
          options.onMoved(record.sessionId)
          return 'moved'
        }
        if (record.type === 'bangent_messages') {traceEpoch = undefined; return 'reset'}
        view = applyRecord(view, record)
        if (next !== undefined) {cursor = next}
        schedule()
      }
    } catch (error) {
      if (!controller.signal.aborted) {throw error}
    } finally {
      dispose()
      stream = undefined
    }
    return 'dropped'
  }

  /** Loads the page before `view`, and reports whether the view grew: the reader retries only what failed. */
  const loadEarlier = async () => {
    if (before === null || traceEpoch === undefined || !live()) {return false}
    try {
      const requested = before
      const epoch = traceEpoch
      const page = await client.history(options.sessionId, requested, { compact: true, traceEpoch: epoch, signal: options.signal })
      if (!live() || before !== requested || traceEpoch !== epoch) {return false}
      // Records may have arrived while the page was in flight: prepend to the view as it is now, and keep its ids absolute.
      view = { ...view, messages: [...page.messages, ...view.messages] }
      base = startOf(page.before)
      before = page.before
      publish()
      return true
    } catch (error) {
      if (!live()) {return false}
      if (error instanceof ApiError && error.status === 409) {restart()}
      else if (!isAgentRestarting(error)) {logWarn('Loading earlier messages failed', error)}
      return false
    }
  }

  const start = async () => {
    options.onLoad({ status: 'loading' })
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
        if (ended === 'reset') {
          cursor = null
          publish()
        } else {schedule()}
        if (cursor === null && live() && snapshot?.cursor !== null) {continue}
        if (snapshot?.cursor === null) {await wait(idleMs)}
        else {await wait(retryMs)}
      } catch (error) {
        if (!live()) {return}
        connected = false
        restarting = isAgentRestarting(error)
        if (restarting) {cursor = null; traceEpoch = undefined}
        publish()
        if (error instanceof ApiError && error.status === 404) {return options.onLoad({ status: 'missing' })}
        await wait(retryMs)
      }
    }
  }

  return {
    start,
    restart,
    loadEarlier,
    wake,
    current: () => ({ snapshot, view, base, traceEpoch }),
  }
}

/**
 * A session as the server keeps it: the snapshot, then every record after its cursor folded into the view. A dropped stream
 * reconnects from the last record it got; a cursor the server cannot continue, or a new Pi, starts again from a snapshot.
 * Updates reach React at most once a frame.
 */
export function useSession(sessionId: string | undefined, { onMoved }: { onMoved: (sessionId: string) => void }) {
  const visit = useMemo(() => ({ sessionId }), [sessionId])
  const [result, setResult] = useState<{ visit: typeof visit; load: SessionLoad }>()
  const generation = useRef(0)
  const notifyMoved = useEffectEvent(onMoved)
  const restart = useRef<() => void>(() => {})
  const loadEarlier = useRef<() => Promise<boolean>>(async () => false)

  useEffect(() => {
    const { sessionId } = visit
    if (sessionId === undefined) {return}
    const run = ++generation.current
    const abort = new AbortController()
    let frame = 0
    const controller = createSessionSync({
      sessionId,
      signal: abort.signal,
      isLive: () => run === generation.current,
      onLoad: (load) => setResult({ visit, load }),
      onMoved: notifyMoved,
      schedule: (publish) => {
        if (frame !== 0) {return}
        frame = requestAnimationFrame(() => {
          frame = 0
          publish()
        })
      },
    })

    restart.current = controller.restart
    loadEarlier.current = controller.loadEarlier

    const onVisible = () => {
      if (document.visibilityState === 'visible') {controller.wake()}
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)

    void controller.start()

    return () => {
      const { snapshot, view, base, traceEpoch } = controller.current()
      if (snapshot) {
        history.delete(sessionId)
        history.set(sessionId, { view, base, traceEpoch })
        if (history.size > 8) {
          const oldest = history.keys().next()
          if (!oldest.done) {history.delete(oldest.value)}
        }
      }
      abort.abort()
      cancelAnimationFrame(frame)
      controller.wake()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [visit])

  /** Reads the session again from a snapshot: after a trust decision, or a prompt that started its Pi. */
  const reload = useCallback(() => restart.current(), [])

  return {
    load: result?.visit === visit ? result.load : idleLoad,
    reload,
    loadEarlier,
    history: sessionId ? history.get(sessionId) : undefined,
  }
}
