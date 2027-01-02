import { ApiError, applyRecord, createSessionView, formatCursor, messageCount, parseCursor } from '@bangent/sdk';
import type { SessionSnapshot, SessionView } from '@bangent/sdk';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { api } from '../api'
import { currentLogin, loginEnded, readAborted } from '../api-fetch'
import { warn } from '../warn'
import { useFirstMemory } from './use-submissions'
import { agentRetryMs, createRetryWaiter, isAgentRestarting } from './agent-restart'
import { combineAbortSignals } from './combine-abort-signals'
import { pagePrefix, readCompactPage } from './reading-position'
import type { ReadingPage } from './reading-position'
import { whileVisible } from './while-visible'

export type SessionLoad =
  | { status: 'loading'; restarting?: boolean }
  | { status: 'missing'; wasOpen: boolean }
  | {
      status: 'ready'
      snapshot: SessionSnapshot
      traceEpoch?: string
      resetReading?: true
      view: SessionView
      usageRevision: number
      connected: boolean
      reconnecting?: true
      restarting: boolean
      /** Pi's index of `view.messages[0]`: a page loaded before it is prepended here, so block ids stay absolute. */
      base: number
      /** The cursor of the page before `view`, or `null` once the whole transcript is loaded. */
      before: string | null
    }

const idleRetryMs = 60_000
const idleLoad: SessionLoad = { status: 'loading' }

/** A visited transcript outlives the page that showed it; a snapshot replaces it on the next visit. */
type Transcript = { view: SessionView; base: number; traceEpoch: string }
const history = new Map<string, Transcript & { draft: string; owner: string; sameLogin: () => boolean }>()

type Opening = { id: string; request: AbortController; first: Promise<SessionSnapshot | undefined> }
let opening: Opening | undefined

function cancelOpening() {
  opening?.request.abort()
  opening = undefined
}

if (typeof window !== 'undefined') {
  window.addEventListener(loginEnded, () => {
    cancelOpening()
    history.clear()
  })
}

/** One handoff across the route change, never a cache of snapshots for future visits. */
export function prepareSession(id: string) {
  cancelOpening()
  const request = new AbortController()
  const first = api.sessions.get(id, { compact: true, openUI: 2, folded: true, signal: request.signal }).catch(() => undefined)
  opening = { id, request, first }
  // A cancelled navigation may never mount the destination.
  window.setTimeout(() => {if (opening?.request === request) {cancelOpening()}}, 5000)
}

/** The Pi message index a history cursor names; `null` means the whole transcript is loaded. */
const startOf = (cursor: string | null) => (cursor === null ? 0 : (parseCursor(cursor)?.seq ?? 0))

export type SessionSyncClient = Pick<typeof api.sessions, 'get' | 'events' | 'history' | 'historyAfter'>

/** `main` joined the page to the live view; `restored` is the restored window with the page added; `failed` can be retried. */
export type PageResult = { kind: 'main' } | { kind: 'restored'; page: ReadingPage } | { kind: 'failed' }

export interface SessionSyncController {
  start: (signal?: AbortSignal) => Promise<void>
  restart: () => void
  /** The page before the restored window, if one is passed and starts before the live view, else before the live view. */
  loadEarlier: (revision: string, restored?: ReadingPage) => Promise<PageResult | undefined>
  /** The page after the restored window, toward the live view. */
  loadLater: (revision: string, restored: ReadingPage) => Promise<PageResult | undefined>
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
  onDisconnect?: () => void
  schedule?: (publish: () => void) => void
  wait?: (ms: number) => Promise<boolean>
  wake?: () => void
  onWarn?: (message: string, error: unknown) => void
  /** A snapshot read already under way; the first load uses it when it succeeds. */
  first?: Promise<SessionSnapshot | undefined> | undefined
  retryMs?: number
  idleMs?: number
}): SessionSyncController {
  const client = options.client ?? api.sessions
  const retryMs = options.retryMs ?? agentRetryMs
  const idleMs = options.idleMs ?? idleRetryMs
  let missing = false
  const live = () => !missing && !readAborted(options.signal) && (options.isLive ? options.isLive() : true)
  let waiter: ReturnType<typeof createRetryWaiter> | undefined
  const wake = options.wake ?? (() => waiter?.wake())
  const logWarn = options.onWarn ?? warn

  let view: SessionView = createSessionView()
  let snapshot: SessionSnapshot | undefined
  let cursor: string | null = null
  let base = 0
  let before: string | null = null
  let usageRevision = 0
  let connected = false
  let reconnecting = false
  let restarting = false
  let traceEpoch: string | undefined
  let recovering = false
  let resetReading = false
  let stream: AbortController | undefined

  // The last stream record can still have a frame queued when the replacement snapshot is refused.
  const markMissing = () => {
    if (!live()) {return}
    missing = true
    options.onLoad({ status: 'missing', wasOpen: snapshot !== undefined })
  }

  const publish = () => {
    if (!live()) {return}
    if (!snapshot) {
      options.onLoad(restarting ? { status: 'loading', restarting: true } : { status: 'loading' })
      return
    }
    options.onLoad({ status: 'ready', snapshot, view, usageRevision, connected, restarting, base, before, ...(reconnecting && { reconnecting: true }), ...(traceEpoch !== undefined && { traceEpoch }), ...(resetReading && { resetReading: true }) })
  }

  const schedule = () => {
    if (options.schedule) {options.schedule(publish)}
    else {publish()}
  }

  const restart = () => {
    if (!live()) {return}
    cursor = null
    reconnecting = true
    traceEpoch = undefined
    recovering = false
    stream?.abort()
    publish()
    wake()
  }

  let first = options.first
  const fetchSnapshot = async (signal: AbortSignal) => {
    let next: SessionSnapshot
    const early = first
    first = undefined
    try {
      next = (early && await early) ?? await client.get(options.sessionId, { compact: true, openUI: 2, folded: true, signal })
    } catch (error) {
      if (signal.aborted) {return false}
      if (error instanceof ApiError && (error.status === 404 || (!snapshot && error.status === 400))) {
        markMissing()
        return false
      }
      throw error
    }
    if (!live() || signal.aborted) {return false}
    const nextBase = startOf(next.history.before)
    const end = base + messageCount(view.messages)
    // A known revision is append-only. Join only windows that meet; never assign indices across a missing interval.
    const keep = recovering && Boolean(traceEpoch) && traceEpoch === next.traceEpoch &&
      base <= nextBase && nextBase <= end && end <= nextBase + messageCount(next.view.messages)
    if (keep) {
      const prefix = pagePrefix(view.messages, nextBase - base)
      view = { ...next.view, messages: [...prefix, ...next.view.messages] }
    } else {
      view = next.view
      base = nextBase
      before = next.history.before
    }
    resetReading = recovering && !keep
    recovering = false
    restarting = false
    traceEpoch = next.traceEpoch
    reconnecting = false
    snapshot = next
    usageRevision++
    cursor = next.cursor
    publish()
    return true
  }

  const follow = async (foreground: AbortSignal): Promise<'reset' | 'moved' | 'dropped'> => {
    if (cursor === null) {return 'dropped'}
    const controller = new AbortController()
    stream = controller
    const { signal, dispose } = combineAbortSignals(controller.signal, foreground)
    try {
      for await (const { cursor: next, record } of client.events(options.sessionId, cursor, { compact: true, openUI: 2, signal })) {
        if (readAborted(signal)) {return 'dropped'}
        if (!connected || reconnecting || restarting) {
          reconnecting = false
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
        // Count completed work, not text deltas, partial tool output or pages prepended by the reader.
        if (record.type === 'message_end' || record.type === 'compaction_end' || record.type === 'agent_settled' ||
            (record.type === 'bangent_host' && record.status === 'exited')) {usageRevision++}
        view = applyRecord(view, record)
        if (next !== undefined) {cursor = next}
        schedule()
      }
      if (!readAborted(signal)) {options.onDisconnect?.()}
    } catch (error) {
      if (!controller.signal.aborted) {throw error}
    } finally {
      dispose()
      if (stream === controller) {stream = undefined}
    }
    return 'dropped'
  }

  /** A page read for the current snapshot and revision, or `undefined` once either has moved on. */
  async function readPage<T>(revision: string, read: (epoch: string) => Promise<T | undefined>, finish: (page: T, epoch: string) => PageResult): Promise<PageResult | undefined> {
    if (recovering || before === null || traceEpoch !== revision || !live()) {return}
    const requested = before
    const source = snapshot
    const boundary = parseCursor(requested)
    if (!boundary) {return}
    const stillCurrent = () => live() && !recovering && snapshot === source && before === requested && traceEpoch === revision
    try {
      const page = await read(boundary.epoch)
      if (!stillCurrent()) {return}
      return page === undefined ? { kind: 'failed' } : finish(page, boundary.epoch)
    } catch (error) {
      if (!stillCurrent()) {return}
      if (error instanceof ApiError && error.status === 409) {
        restart()
        return
      }
      if (!isAgentRestarting(error)) {logWarn('Loading history failed', error)}
      return { kind: 'failed' }
    }
  }

  const loadEarlier: SessionSyncController['loadEarlier'] = async (revision, restored) => {
    const end = restored?.base ?? base
    if (end <= 0 || end > base) {return}
    return readPage(revision, (epoch) => readCompactPage(client, options.sessionId, revision, { epoch, seq: end }, options.signal), (page, epoch) => {
      if (restored && restored.base + messageCount(restored.messages) < base) {
        return { kind: 'restored', page: { base: page.base, messages: [...page.messages, ...restored.messages] } }
      }
      const joined = restored ? pagePrefix(restored.messages, base - restored.base) : []
      view = { ...view, messages: [...page.messages, ...joined, ...view.messages] }
      base = page.base
      before = base === 0 ? null : formatCursor({ epoch, seq: base })
      publish()
      return { kind: 'main' }
    })
  }

  const loadLater: SessionSyncController['loadLater'] = async (revision, restored) => {
    const from = restored.base + messageCount(restored.messages)
    if (from >= base) {return}
    return readPage(revision, async (epoch) => {
      const page = await client.historyAfter(options.sessionId, formatCursor({ epoch, seq: from }), { compact: true, openUI: 2, folded: true, traceEpoch: revision, signal: options.signal })
      return page.messages.length > 0 ? page : undefined
    }, (page) => ({ kind: 'restored', page: { base: restored.base, messages: [...restored.messages, ...page.messages] } }))
  }

  const start = async (signal = options.signal) => {
    const watching = () => live() && !signal.aborted
    if (!watching()) {return}
    waiter = createRetryWaiter(signal)
    const wait = options.wait ?? waiter.wait
    if (!snapshot) {options.onLoad({ status: 'loading' })}
    else if (!view.running && cursor !== null) {
      // The rail may have missed metadata (e.g. archived elsewhere) not present in transcript events.
      recovering = true
      cursor = null
      reconnecting = true
      publish()
    }
    while (watching()) {
      try {
        // An idle stream may resume with only heartbeats. Check unread results and
        // editable answers against a fresh snapshot, keeping the joined window.
        if (reconnecting && cursor !== null && (view.resultId || view.currentAnswer) && !view.running) {
          recovering = true
          cursor = null
        }
        if (cursor === null) {
          if (!(await fetchSnapshot(signal)) || !watching()) {return}
        }
        const ended = await follow(signal)
        if (ended === 'moved' || !watching()) {return}
        connected = false
        reconnecting = snapshot?.cursor !== null
        if (ended === 'reset') {
          cursor = null
          publish()
        } else {schedule()}
        if (cursor === null && live() && snapshot?.cursor !== null) {continue}
        if (snapshot?.cursor === null) {await wait(idleMs)}
        else {await wait(retryMs)}
      } catch (error) {
        if (!watching()) {return}
        options.onDisconnect?.()
        if (error instanceof ApiError && error.status === 404) {return markMissing()}
        connected = false
        reconnecting = true
        restarting = isAgentRestarting(error)
        if (restarting) {cursor = null; traceEpoch = undefined; recovering = false}
        publish()
        await wait(retryMs)
      }
    }
  }

  return {
    start,
    restart,
    loadEarlier,
    loadLater,
    wake,
    current: () => ({ snapshot, view, base, traceEpoch }),
  }
}

/**
 * A session as the server keeps it: the snapshot, then every record after its cursor folded into the view. A dropped stream
 * reconnects from the last record it got; a cursor the server cannot continue, or a new Pi, starts again from a snapshot.
 * Updates reach React at most once a frame.
 */
export function useSession(sessionId: string | undefined, { owner, onMoved, onDeleted }: {
  owner: string | undefined
  onMoved: (sessionId: string) => void
  onDeleted: (sessionId: string) => void
}) {
  const memory = useFirstMemory()
  const visit = useMemo(() => ({ sessionId, owner }), [sessionId, owner])
  const cached = sessionId ? history.get(sessionId) : undefined
  const visible = useRef<(Transcript & { snapshot: SessionSnapshot; draft: string }) | undefined>(undefined)
  const rememberWindow = useCallback((snapshot: SessionSnapshot, traceEpoch: string, view: SessionView, base: number, draft: string) => {
    visible.current = { snapshot, traceEpoch, view, base, draft }
  }, [])
  const [result, setResult] = useState<{ visit: typeof visit; load: SessionLoad }>()
  const notifyMoved = useEffectEvent(onMoved)
  const notifyDeleted = useEffectEvent(onDeleted)
  const active = useRef<{ visit: typeof visit; controller: SessionSyncController } | undefined>(undefined)
  const loadEarlier = useRef<SessionSyncController['loadEarlier']>(async () => undefined)
  const loadLater = useRef<SessionSyncController['loadLater']>(async () => undefined)
  const hasPromptReceipt = useCallback((session: string, id: string) => {
    const source = active.current
    return source?.visit.sessionId === session && source.controller.current().view.promptReceipts.includes(id)
  }, [])

  useEffect(() => {
    const { sessionId, owner } = visit
    if (sessionId === undefined) {return}
    const sameLogin = currentLogin()
    let ended = false
    const end = () => {ended = true}
    window.addEventListener(loginEnded, end)
    const early = opening?.id === sessionId && sameLogin() ? opening : undefined
    if (early) {opening = undefined}
    const abort = early?.request ?? new AbortController()
    let frame = 0
    const controller = createSessionSync({
      sessionId,
      first: early?.first,
      signal: abort.signal,
      isLive: () => active.current?.controller === controller,
      onLoad: (load) => {
        if (load.status === 'missing') {
          active.current = undefined
          history.delete(sessionId)
          ended = true
          memory.changed(sessionId, null)
          if (load.wasOpen) {
            // Retire the editor before the next input event, even when navigation takes another turn.
            return flushSync(() => {
              notifyDeleted(sessionId)
              setResult({ visit, load })
            })
          }
        }
        if (load.status === 'ready') {memory.changed(sessionId, load.snapshot.session)}
        setResult({ visit, load })
      },
      onDisconnect: memory.interrupted,
      onMoved: notifyMoved,
      schedule: (publish) => {
        if (frame !== 0) {return}
        frame = requestAnimationFrame(() => {
          frame = 0
          publish()
        })
      },
    })

    active.current = { visit, controller }
    loadEarlier.current = controller.loadEarlier
    loadLater.current = controller.loadLater

    const stop = whileVisible(signal => {
      window.addEventListener('online', controller.wake, { signal })
      void controller.start(signal)
    })

    return () => {
      active.current = undefined
      window.removeEventListener(loginEnded, end)
      const { snapshot, view, base, traceEpoch } = controller.current()
      if (snapshot) {history.delete(sessionId)}
      if (snapshot?.session.id === sessionId && owner && traceEpoch && !ended && sameLogin()) {
        // A restored stretch may be several pages away from the live tail. Remember the one the owner saw.
        const shown = visible.current
        const saved = shown?.snapshot === snapshot && shown.traceEpoch === traceEpoch ? shown : { view, base, draft: '' }
        history.set(sessionId, { view: saved.view, base: saved.base, draft: saved.draft, traceEpoch, owner, sameLogin })
        if (history.size > 8) {
          const oldest = history.keys().next()
          if (!oldest.done) {history.delete(oldest.value)}
        }
      }
      stop()
      abort.abort()
      cancelAnimationFrame(frame)
    }
  }, [visit, memory])

  const isCurrent = useCallback(() => active.current?.visit === visit, [visit])
  /** Reads this visit again after a trust decision, or a prompt that started its Pi. */
  const reload = useCallback(() => {if (isCurrent()) {active.current?.controller.restart()}}, [isCurrent])

  const load = result?.visit === visit ? result.load : idleLoad
  return {
    load,
    isCurrent,
    reload,
    loadEarlier,
    loadLater,
    hasPromptReceipt,
    rememberWindow,
    history: load.status === 'loading' && cached && cached.owner === owner && cached.sameLogin() ? cached : undefined,
  }
}
