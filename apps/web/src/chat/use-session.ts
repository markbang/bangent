import { ApiError, applyRecord, createSessionView, formatCursor, parseCursor } from '@bangent/sdk';
import type { SessionSnapshot, SessionView } from '@bangent/sdk';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { warn } from '../warn'
import { agentRetryMs, createRetryWaiter, isAgentRestarting } from './agent-restart'
import { combineAbortSignals } from './combine-abort-signals'
import { readCompactPage } from './reading-position'
import type { ReadingPage } from './reading-position'

export type SessionLoad =
  | { status: 'loading'; restarting?: boolean }
  | { status: 'missing' }
  | {
      status: 'ready'
      snapshot: SessionSnapshot
      traceEpoch?: string
      resetReading?: true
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

type EarlierScope = { edge: 'top' | 'gap'; restored: ReadingPage }
type EarlierResult = { kind: 'main' } | { kind: 'restored'; page: ReadingPage }

export interface SessionSyncController {
  start: () => Promise<void>
  restart: () => void
  loadEarlier: (revision: string, scope?: EarlierScope) => Promise<EarlierResult | undefined>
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
  let recovering = false
  let resetReading = false
  let stream: AbortController | undefined

  const publish = () => {
    if (!live()) {return}
    if (!snapshot) {
      options.onLoad(restarting ? { status: 'loading', restarting: true } : { status: 'loading' })
      return
    }
    options.onLoad({ status: 'ready', snapshot, view, connected, restarting, base, before, ...(traceEpoch !== undefined && { traceEpoch }), ...(resetReading && { resetReading: true }) })
  }

  const schedule = () => {
    if (options.schedule) {options.schedule(publish)}
    else {publish()}
  }

  const restart = () => {
    cursor = null
    traceEpoch = undefined
    recovering = false
    stream?.abort()
    publish()
    wake()
  }

  const fetchSnapshot = async () => {
    let next: SessionSnapshot
    try {
      next = await client.get(options.sessionId, { compact: true, signal: options.signal })
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
        if (live()) {options.onLoad({ status: 'missing' })}
        return false
      }
      throw error
    }
    if (!live()) {return false}
    const nextBase = startOf(next.history.before)
    const end = base + view.messages.length
    // A known revision is append-only. Join only windows that meet; never assign indices across a missing interval.
    const keep = recovering && Boolean(traceEpoch) && traceEpoch === next.traceEpoch &&
      nextBase <= end && end <= nextBase + next.view.messages.length
    if (keep) {
      const suffix = next.view.messages.slice(end - nextBase)
      view = { ...next.view, messages: suffix.length > 0 ? [...view.messages, ...suffix] : view.messages }
    } else {
      view = next.view
      base = nextBase
      before = next.history.before
    }
    resetReading = recovering && !keep
    recovering = false
    restarting = false
    traceEpoch = next.traceEpoch
    snapshot = next
    cursor = next.cursor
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
        if (record.type === 'bangent_reset') {recovering = true; return 'reset'}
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

  const loadEarlier: SessionSyncController['loadEarlier'] = async (revision, scope) => {
    if (recovering || before === null || traceEpoch !== revision || !live()) {return}
    const requested = before
    const source = snapshot
    const boundary = parseCursor(requested)
    const restored = scope?.restored
    const restoredEnd = restored ? restored.base + restored.messages.length : 0
    const end = scope?.edge === 'top' ? scope.restored.base : base
    if (!boundary || end <= 0 || end > base) {return}
    const stillCurrent = () => live() && !recovering && snapshot === source && before === requested && traceEpoch === revision
    try {
      const page = await readCompactPage(client, options.sessionId, revision, { epoch: boundary.epoch, seq: end }, options.signal)
      if (!page || !stillCurrent()) {return}
      if (scope?.edge === 'top' && restored && restoredEnd < base) {
        return { kind: 'restored', page: { base: page.base, messages: [...page.messages, ...restored.messages] } }
      }
      let messages = page.messages
      let start = page.base
      if (scope?.edge === 'gap' && restored && page.base <= restoredEnd) {
        // The gap ends at the displayed older window, even if the page overlaps it.
        messages = [...restored.messages, ...messages.slice(restoredEnd - page.base)]
        start = restored.base
      } else if (restored && scope?.edge === 'top') {
        messages = [...messages, ...restored.messages.slice(0, base - end)]
      }
      view = { ...view, messages: [...messages, ...view.messages] }
      base = start
      before = start === 0 ? null : formatCursor({ epoch: boundary.epoch, seq: start })
      publish()
      return { kind: 'main' }
    } catch (error) {
      if (!stillCurrent()) {return}
      if (error instanceof ApiError && error.status === 409) {restart()}
      else if (!isAgentRestarting(error)) {logWarn('Loading earlier messages failed', error)}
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
        if (restarting) {cursor = null; traceEpoch = undefined; recovering = false}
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
  const loadEarlier = useRef<SessionSyncController['loadEarlier']>(async () => undefined)
  const receiptSource = useRef<{ session: string; current: SessionSyncController['current'] } | undefined>(undefined)
  const hasPromptReceipt = useCallback((session: string, id: string) => {
    const source = receiptSource.current
    return source?.session === session && source.current().view.promptReceipts.includes(id)
  }, [])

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
    receiptSource.current = { session: sessionId, current: controller.current }

    const onVisible = () => {
      if (document.visibilityState === 'visible') {controller.wake()}
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)

    void controller.start()

    return () => {
      receiptSource.current = undefined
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
    hasPromptReceipt,
    history: sessionId ? history.get(sessionId) : undefined,
  }
}
