import type { SessionListEntry, SessionListEvent, SessionSummary } from '@bangent/sdk'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { api } from '../api'
import { readAborted } from '../api-fetch'
import { warn } from '../warn'
import {
  anyChannelRestarting,
  createRetryWaiter,
  initialRestartChannels,
  isAgentRestarting,
  retryWhileAgentRestarting,
  setRestartChannel,
  watchSessionListLoop,
} from './agent-restart'
import type { RestartChannels } from './agent-restart'
import { useFirstMemory, useFirstPrompts } from './use-submissions'

/** Sessions in one page: enough to fill the rail, few enough to read in one query. */
const pageSize = 30

/** Project deletion can remove a newly created row before its 201 reaches the page. Keep at most one page of
 * exact removal IDs while replies are outstanding. Missing evidence falls back to the usual cleanup. */
export function createRemovalTracker() {
  const removed = new Set<string>()
  let pending = 0
  return {
    begin: () => {
      pending++
      return (id: string | undefined) => {
        const gone = id !== undefined && removed.delete(id)
        if (--pending === 0) {removed.clear()}
        return gone
      }
    },
    record(event: Exclude<SessionListEvent, { type: 'ready' }>) {
      if (pending === 0) {return}
      if (event.type === 'upsert') {removed.delete(event.session.id)}
      else if (removed.size < pageSize) {removed.add(event.id)}
    },
    clear: () => removed.clear(),
  }
}

/** What the rail shows: one project (none: all of them) and the search text. */
type SessionView = { scope: string | undefined; q: string }

type Page = { rows: ReadonlyArray<SessionListEntry>; cursor: string | null }

const empty: Page = { rows: [], cursor: null }

const withTitles = (rows: ReadonlyArray<SessionListEntry>, titles: Record<string, { title: string }>) =>
  rows.map((row) => (titles[row.id] ? { ...row, title: titles[row.id].title } : row))

const needleOf = (view: SessionView) => view.q.trim().toLowerCase()

const named = (entry: SessionListEntry, view: SessionView) => {
  const needle = needleOf(view)
  return needle === '' || entry.title.toLowerCase().includes(needle) || entry.project.toLowerCase().includes(needle)
}

/** Archived rows ignore the scope: the archive holds every project's. */
const inLive = (entry: SessionListEntry, view: SessionView) =>
  !entry.archived && named(entry, view) && (view.scope === undefined || entry.project === view.scope)

const inArchive = (entry: SessionListEntry, view: SessionView) => entry.archived === true && named(entry, view)

/** Replaces the row in place, or puts it on top when it moves up; equally old rows keep their order. */
function place(rows: ReadonlyArray<SessionListEntry>, entry: SessionListEntry): ReadonlyArray<SessionListEntry> {
  const index = rows.findIndex((row) => row.id === entry.id)
  const next = index === -1 ? [entry, ...rows] : rows.map((row, at) => (at === index ? entry : row))
  return [...next].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** A page after another: a row that moved up while the page loaded must not appear twice. */
function merge(rows: ReadonlyArray<SessionListEntry>, more: ReadonlyArray<SessionListEntry>): ReadonlyArray<SessionListEntry> {
  const seen = new Set(rows.map((row) => row.id))
  return [...rows, ...more.filter((row) => !seen.has(row.id))]
}

/** The page, with the rows the stream changed meanwhile: a session created while the page loaded is not dropped again. */
function merged(rows: ReadonlyArray<SessionListEntry>, page: ReadonlyArray<SessionListEntry>): ReadonlyArray<SessionListEntry> {
  return [...merge(rows, page)].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** The first page again, and the pages the rail already read below it: rows above it that it no longer lists are gone. */
function resynced(rows: ReadonlyArray<SessionListEntry>, page: ReadonlyArray<SessionListEntry>): ReadonlyArray<SessionListEntry> {
  const oldest = page.at(-1)?.updatedAt ?? Number.POSITIVE_INFINITY
  return [...page, ...rows.filter((row) => row.updatedAt < oldest)].sort((a, b) => b.updatedAt - a.updatedAt)
}

function placeIn(page: Page, entry: SessionListEntry, belongs: boolean): Page {
  const present = page.rows.some((row) => row.id === entry.id)
  if (!belongs) {return present ? { ...page, rows: page.rows.filter((row) => row.id !== entry.id) } : page}
  // A row older than the last page loaded belongs below it: renaming it does not bring it to the top.
  const last = page.rows.at(-1)
  if (!present && page.cursor !== null && last !== undefined && entry.updatedAt < last.updatedAt) {return page}
  return { ...page, rows: place(page.rows, entry) }
}

/**
 * The rail's rows: one page at a time, newest first, for the project and search the page shows. The stream only carries the
 * rows that changed, so a page read and the stream together decide what the rail holds; `ready` says the stream listens, so
 * no change falls between the two.
 */
export function useSessionList(enabled: boolean) {
  // The rail survives page remounts between a new chat and a session.
  const [picked, setPicked] = useState<{ id: string; pointer: boolean }>()
  const [scopePreference, setScopePreference] = useState<string>()
  const memory = useFirstMemory()
  const { unconfirmed: firstPrompts, sessionChanged } = useFirstPrompts()
  const [removals] = useState(createRemovalTracker)
  // A share or deletion must retire open private controls even when a rail filter excludes the chat.
  const guard = useRef<{ session: string; close: () => void }>(undefined)
  const guardPrivateChat = useCallback((session: string, close: () => void) => {
    guard.current = { session, close }
    return () => {guard.current = undefined}
  }, [])
  const memoryGuard = useRef<(id?: string, session?: SessionSummary) => void>(undefined)
  const guardProjectMemory = useCallback((check: (id?: string, session?: SessionSummary) => void) => {
    memoryGuard.current = check
    return () => {memoryGuard.current = undefined}
  }, [])
  const [view, setViewState] = useState<SessionView>()
  const [live, setLive] = useState<Page>(empty)
  const [archived, setArchived] = useState<Page>(empty)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [archivedCount, setArchivedCount] = useState(0)
  const [archiveOpen, setArchiveOpenState] = useState(false)
  const [archivedState, setArchivedState] = useState<Record<string, boolean>>({})
  const [archivingIds, setArchivingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [ready, setReady] = useState(false)
  // The first page can exclude a changed private chat. Keep the stream's invalidations independent of the rail filter.
  const [workRevision, setWorkRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [archivedLoading, setArchivedLoading] = useState(false)
  const [archivedLoadingMore, setArchivedLoadingMore] = useState(false)
  const [restartChannels, setRestartChannels] = useState<RestartChannels>(initialRestartChannels)
  const [titles, setTitles] = useState<Record<string, { title: string; token: symbol }>>({})
  const generation = useRef(0)
  const archiveGeneration = useRef(0)
  const liveRef = useRef(live)
  const archivedRef = useRef(archived)
  const archivedCountRef = useRef(archivedCount)
  const archivedStateRef = useRef(archivedState)
  const archivingRef = useRef(new Set<string>())
  const optimisticArchive = useRef(new Map<string, boolean>())
  const viewRef = useRef(view)
  const more = useRef(false)
  const moreArchived = useRef(false)
  const countsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const resyncAbort = useRef<AbortController | undefined>(undefined)
  const listening = useRef(false)
  const markRestarting = useCallback((channel: keyof RestartChannels, value: boolean) => {
    setRestartChannels((current) => setRestartChannel(current, channel, value))
  }, [])
  useEffect(() => {
    liveRef.current = live
    archivedRef.current = archived
  }, [live, archived])

  const updateArchivedCount = useCallback((next: number) => {
    const clamped = Math.max(0, next)
    archivedCountRef.current = clamped
    setArchivedCount(clamped)
    if (clamped === 0) {
      setArchiveOpenState(false)
      markRestarting('archived', false)
    }
  }, [markRestarting])

  const recordArchivedState = useCallback((id: string, value: boolean | undefined) => {
    if (value === undefined) {
      if (!(id in archivedStateRef.current)) {return}
      const { [id]: _removed, ...rest } = archivedStateRef.current
      archivedStateRef.current = rest
      setArchivedState(rest)
      return
    }
    if (archivedStateRef.current[id] === value) {return}
    archivedStateRef.current = { ...archivedStateRef.current, [id]: value }
    setArchivedState(archivedStateRef.current)
  }, [])

  /** A new view starts empty: its page arrives in one query, and the stream adds what changes meanwhile. */
  const setView = useCallback((scope: string | undefined, q: string) => {
    const current = viewRef.current
    if (current !== undefined && current.scope === scope && current.q === q) {return}
    viewRef.current = { scope, q }
    setViewState({ scope, q })
    setLive(empty)
    setArchived(empty)
    setLoading(true)
    setArchivedLoading(true)
  }, [])

  const setArchiveOpen = useCallback((open: boolean) => {
    setArchiveOpenState(open)
    if (open) {
      setArchived(empty)
      setArchivedLoading(true)
    } else {
      markRestarting('archived', false)
    }
  }, [markRestarting])

  useEffect(() => {
    if (!enabled || !ready || view === undefined) {return}
    resyncAbort.current?.abort()
    const abort = new AbortController()
    const mine = ++generation.current
    void retryWhileAgentRestarting(
      () => api.sessions.list({ scope: view.scope, q: view.q, limit: pageSize }, { signal: abort.signal }),
      {
        signal: abort.signal,
        onRestarting: (value) => {
          if (generation.current === mine) {markRestarting('list', value)}
        },
      },
    ).then((result) => {
      if (generation.current !== mine || readAborted(abort.signal)) {return}
      if (result.ok) {
        const page = result.value
        memory.listed(page.sessions)
        setLive((now) => ({ rows: merged(now.rows, page.sessions), cursor: page.nextCursor }))
        setCounts(page.counts)
        updateArchivedCount(page.archivedCount)
        setLoading(false)
        return
      }
      if (!result.aborted) {
        setLoading(false)
        warn('Reading the session list failed', result.error)
      }
    })
    return () => abort.abort()
  }, [enabled, ready, view, markRestarting, updateArchivedCount, memory])

  useEffect(() => {
    if (!enabled || !ready || view === undefined || !archiveOpen) {return}
    const abort = new AbortController()
    const mine = ++archiveGeneration.current
    void retryWhileAgentRestarting(
      () => api.sessions.list({ q: view.q, archived: true, limit: pageSize }, { signal: abort.signal }),
      {
        signal: abort.signal,
        onRestarting: (value) => {
          if (archiveGeneration.current === mine) {markRestarting('archived', value)}
        },
      },
    ).then((result) => {
      if (archiveGeneration.current !== mine || readAborted(abort.signal)) {return}
      if (result.ok) {
        const page = result.value
        memory.listed(page.sessions)
        setArchived((now) => ({ rows: merged(now.rows, page.sessions), cursor: page.nextCursor }))
        setArchivedLoading(false)
        return
      }
      if (!result.aborted) {
        setArchivedLoading(false)
        warn('Reading the archived sessions failed', result.error)
      }
    })
    return () => abort.abort()
  }, [enabled, ready, view, archiveOpen, markRestarting, memory])

  const loadMore = useCallback(async () => {
    const current = viewRef.current
    const page = liveRef.current
    if (more.current || current === undefined || page.cursor === null || readAborted()) {return}
    more.current = true
    setLoadingMore(true)
    const mine = generation.current
    try {
      const next = await api.sessions.list({ scope: current.scope, q: current.q, before: page.cursor, limit: pageSize })
      if (readAborted()) {return}
      memory.listed(next.sessions)
      if (generation.current === mine) {setLive((now) => ({ rows: merge(now.rows, next.sessions), cursor: next.nextCursor }))}
    } catch (error) {
      if (!readAborted() && !isAgentRestarting(error)) {warn('Reading the next page of sessions failed', error)}
    } finally {
      more.current = false
      if (!readAborted()) {setLoadingMore(false)}
    }
  }, [memory])

  const loadMoreArchived = useCallback(async () => {
    const current = viewRef.current
    const page = archivedRef.current
    if (moreArchived.current || current === undefined || page.cursor === null || readAborted()) {return}
    moreArchived.current = true
    setArchivedLoadingMore(true)
    const mine = archiveGeneration.current
    try {
      const next = await api.sessions.list({ q: current.q, archived: true, before: page.cursor, limit: pageSize })
      if (readAborted()) {return}
      memory.listed(next.sessions)
      if (archiveGeneration.current === mine) {setArchived((now) => ({ rows: merge(now.rows, next.sessions), cursor: next.nextCursor }))}
    } catch (error) {
      if (!readAborted() && !isAgentRestarting(error)) {warn('Reading the next page of archived sessions failed', error)}
    } finally {
      moreArchived.current = false
      if (!readAborted()) {setArchivedLoadingMore(false)}
    }
  }, [memory])

  /** One row is enough to read the counts a page carries, and is cheaper than recounting by hand from merges. */
  const refreshCounts = useCallback((delayMs = 400) => {
    clearTimeout(countsTimer.current)
    const run = () => {
      if (readAborted()) {return}
      void api.sessions
        .list({ limit: 1 })
        .then((page) => {
          if (readAborted()) {return}
          memory.listed(page.sessions)
          setCounts(page.counts)
          updateArchivedCount(page.archivedCount)
        })
        .catch((error: unknown) => {
          if (!readAborted() && !isAgentRestarting(error)) {warn('Reading the session counts failed', error)}
        })
    }
    if (delayMs === 0) {
      run()
      return
    }
    countsTimer.current = setTimeout(run, delayMs)
  }, [updateArchivedCount, memory])
  useEffect(() => () => {
    clearTimeout(countsTimer.current)
    resyncAbort.current?.abort()
  }, [])

  /** A reconnected stream missed what changed while it was away: the first page tells, without dropping the pages below. */
  const resync = useEffectEvent(() => {
    const current = viewRef.current
    if (current === undefined) {return}
    resyncAbort.current?.abort()
    const abort = new AbortController()
    resyncAbort.current = abort
    const mine = generation.current
    void retryWhileAgentRestarting(
      () => api.sessions.list({ scope: current.scope, q: current.q, limit: pageSize }, { signal: abort.signal }),
      {
        signal: abort.signal,
        onRestarting: (value) => {
          if (generation.current === mine) {markRestarting('list', value)}
        },
      },
    ).then((result) => {
      if (generation.current !== mine || readAborted(abort.signal)) {return}
      if (result.ok) {
        const page = result.value
        memory.listed(page.sessions)
        setCounts(page.counts)
        updateArchivedCount(page.archivedCount)
        setLive((now) => (now.cursor === null
          ? { rows: page.sessions, cursor: page.nextCursor }
          : { rows: resynced(now.rows, page.sessions), cursor: now.cursor }))
        setLoading(false)
        return
      }
      if (!result.aborted) {warn('Refreshing the session list failed', result.error)}
    })
  })

  const apply = useEffectEvent((event: Exclude<SessionListEvent, { type: 'ready' }>) => {
    setWorkRevision(n => n + 1)
    removals.record(event)
    if (event.type === 'remove') {memoryGuard.current?.(event.id)}
    else {memoryGuard.current?.(event.session.id, event.session)}
    const watching = guard.current
    if (watching && (event.type === 'remove' ? watching.session === event.id :
      watching.session === event.session.id && (event.session.shared || event.session.archived))) {watching.close()}
    if (event.type === 'remove') {
      sessionChanged(event.id, null)
      const wasArchived = archivedStateRef.current[event.id] ?? archivedRef.current.rows.some((row) => row.id === event.id)
      recordArchivedState(event.id, undefined)
      optimisticArchive.current.delete(event.id)
      setLive((page) => (page.rows.some((row) => row.id === event.id) ? { ...page, rows: page.rows.filter((row) => row.id !== event.id) } : page))
      setArchived((page) => (page.rows.some((row) => row.id === event.id) ? { ...page, rows: page.rows.filter((row) => row.id !== event.id) } : page))
      if (wasArchived) {updateArchivedCount(archivedCountRef.current - 1)}
      refreshCounts()
      return
    }
    const current = viewRef.current
    if (current === undefined) {return}
    const { session } = event
    sessionChanged(session.id, session)
    const isArchived = session.archived === true
    const prevArchived = archivedStateRef.current[session.id] ?? (
      archivedRef.current.rows.some((row) => row.id === session.id)
        ? true
        : liveRef.current.rows.some((row) => row.id === session.id)
          ? false
          : undefined
    )
    recordArchivedState(session.id, isArchived)
    setLive((page) => placeIn(page, session, inLive(session, current)))
    setArchived((page) => placeIn(page, session, inArchive(session, current)))
    if (optimisticArchive.current.get(session.id) === isArchived) {
      optimisticArchive.current.delete(session.id)
    } else if (prevArchived !== undefined && prevArchived !== isArchived) {
      updateArchivedCount(archivedCountRef.current + (isArchived ? 1 : -1))
    }
    refreshCounts()
  })

  useEffect(() => {
    if (!enabled) {return}
    const abort = new AbortController()
    const waiter = createRetryWaiter(abort.signal)
    const onVisible = () => {
      if (document.visibilityState === 'visible') {waiter.wake()}
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    void watchSessionListLoop({
      async *watch(signal) {
        try {yield* api.sessions.watchList({ signal })}
        finally {
          removals.clear()
          if (!readAborted(signal)) {
            memory.interrupted()
            memoryGuard.current?.()
          }
        }
      },
      signal: abort.signal,
      onReady: () => {
        if (listening.current) {resync()}
        listening.current = true
        setReady(true)
        setWorkRevision(n => n + 1)
      },
      onEvent: apply,
      onRestarting: (value) => markRestarting('watch', value),
      onError: (error) => warn('Watching sessions failed', error),
      wait: waiter.wait,
    })
    return () => {
      abort.abort()
      waiter.wake()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [enabled, markRestarting, removals, memory])

  const rename = async (id: string, title: string) => {
    const token = Symbol()
    setTitles((current) => ({ ...current, [id]: { token, title: title.trim() || 'Untitled' } }))
    try {
      const saved = await api.sessions.rename(id, title)
      setLive((page) => ({ ...page, rows: page.rows.map((row) => (row.id === id ? { ...row, title: saved.title } : row)) }))
      setArchived((page) => ({ ...page, rows: page.rows.map((row) => (row.id === id ? { ...row, title: saved.title } : row)) }))
    } finally {
      setTitles((current) => {
        if (current[id]?.token !== token) {return current}
        const { [id]: _done, ...rest } = current
        return rest
      })
    }
  }

  const setArchivedSession = useCallback(async (id: string, nextArchived: boolean): Promise<SessionSummary | undefined> => {
    if (archivingRef.current.has(id)) {return undefined}
    archivingRef.current.add(id)
    setArchivingIds(new Set(archivingRef.current))

    const prevLive = liveRef.current
    const prevArchived = archivedRef.current
    const prevArchivedCount = archivedCountRef.current
    const prevKnown = archivedStateRef.current[id]
    const existing = prevLive.rows.find((row) => row.id === id) ?? prevArchived.rows.find((row) => row.id === id)
    const wasArchived = prevKnown ?? (existing ? existing.archived === true : !nextArchived)
    const changed = wasArchived !== nextArchived

    if (changed) {
      optimisticArchive.current.set(id, nextArchived)
      recordArchivedState(id, nextArchived)
      updateArchivedCount(prevArchivedCount + (nextArchived ? 1 : -1))
      if (existing) {
        const updated = { ...existing }
        if (nextArchived) {updated.archived = true}
        else {delete updated.archived}
        const currentView = viewRef.current
        if (currentView !== undefined) {
          setLive((page) => placeIn(page, updated, inLive(updated, currentView)))
          setArchived((page) => placeIn(page, updated, inArchive(updated, currentView)))
        }
        if (existing.hasMessages) {
          setCounts((current) => ({
            ...current,
            [existing.project]: Math.max(0, (current[existing.project] ?? 0) + (nextArchived ? -1 : 1)),
          }))
        }
      }
    }

    try {
      const saved = await api.sessions.setArchived(id, nextArchived)
      recordArchivedState(id, saved.archived === true)
      refreshCounts(0)
      return saved
    } catch (error) {
      if (changed) {
        optimisticArchive.current.delete(id)
        recordArchivedState(id, prevKnown)
        setLive(prevLive)
        setArchived(prevArchived)
        updateArchivedCount(prevArchivedCount)
        refreshCounts(0)
      }
      throw error
    } finally {
      archivingRef.current.delete(id)
      setArchivingIds(new Set(archivingRef.current))
    }
  }, [recordArchivedState, refreshCounts, updateArchivedCount])

  // Empty sessions are absent on a fresh page. Supply only known first prompts, never extra search results.
  const unconfirmed = new Map<string, string>()
  const missing: Array<SessionListEntry> = []
  for (const { session, text } of firstPrompts) {
    const { id } = session
    const listed = live.rows.some((row) => row.id === id) || archived.rows.some((row) => row.id === id)
    if (!listed) {
      if (!view || needleOf(view) || (archivedState[id] ?? session.archived)) {continue}
      if (view.scope !== undefined && view.scope !== session.project) {continue}
      missing.push({ id, title: session.title, project: session.project, hasMessages: false, running: false, updatedAt: 0 })
    }
    unconfirmed.set(id, text)
  }

  return {
    picked,
    setPicked,
    scopePreference,
    setScopePreference,
    trackCreation: removals.begin,
    guardPrivateChat,
    guardProjectMemory,
    workRevision,
    unconfirmed,
    sessionChanged,
    loading,
    restarting: anyChannelRestarting({ ...restartChannels, archived: archiveOpen && restartChannels.archived }),
    sessions: withTitles(missing.length ? [...missing, ...live.rows] : live.rows, titles),
    hasMore: live.cursor !== null,
    loadingMore,
    loadMore,
    archived: withTitles(archived.rows, titles),
    archivedCount,
    archivedState,
    archivingIds,
    archivedLoading,
    archivedLoadingMore,
    archivedHasMore: archived.cursor !== null,
    loadMoreArchived,
    archiveOpen,
    setArchiveOpen,
    counts,
    setView,
    rename,
    setArchived: setArchivedSession,
  }
}
