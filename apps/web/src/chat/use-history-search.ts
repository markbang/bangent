import { maxSessionSearchQueryLength } from '@bangent/sdk'
import type { SessionSearchHit, SessionSnapshot } from '@bangent/sdk'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import { locateHistoryHit, scanHistory, searchNeedsSnapshot } from './history-search'
import type { HistoryLocation, HistorySearchScope, SearchContinuation } from './history-search'

const idle = { phase: 'idle', total: 0 } as const
type ScanState = { phase: 'idle' | 'scanning' | 'paused' | 'done' | 'stale' | 'failed' | 'refreshing' | 'invalid'; total: number }
type Selection = { index: number; location?: HistoryLocation; pendingIndex?: number; failed?: boolean }
const noSelection: Selection = { index: -1 }

export function useHistorySearch(sessionId: string | undefined, snapshot: SessionSnapshot | undefined, traceEpoch: string | undefined, reload: () => void) {
  const [editor, setEditor] = useState<{ sessionId: string | undefined; query: string }>()
  const [scope, setScope] = useState<HistorySearchScope & { from?: SearchContinuation }>()
  const [state, setState] = useState<ScanState>(idle)
  const [selection, setSelection] = useState<Selection>(noSelection)
  const [refresh, setRefresh] = useState<{ previous: SessionSnapshot | undefined }>()
  const scan = useRef<AbortController | undefined>(undefined)
  const navigation = useRef<AbortController | undefined>(undefined)
  const hits = useRef<Array<SessionSearchHit>>([])
  const continuation = useRef<SearchContinuation | undefined>(undefined)
  const open = editor !== undefined && editor.sessionId === sessionId
  const query = open ? editor.query : ''
  const current = open && scope && scope.sessionId === sessionId && scope.query === query && scope.traceEpoch === traceEpoch
  const visibleState = !open ? idle : scope && !current ? { phase: 'stale', total: 0 } as const : state
  const visibleSelection = current ? selection : noSelection

  const cancel = () => {
    scan.current?.abort()
    navigation.current?.abort()
    hits.current = []
    continuation.current = undefined
  }
  const reset = () => {
    cancel()
    setScope(undefined)
    setSelection(noSelection)
    setRefresh(undefined)
  }
  const begin = (next: string, epoch: string | undefined) => {
    reset()
    if (!next.trim()) {setState(idle)}
    else if (next.length > maxSessionSearchQueryLength || /[\uD800-\uDFFF]/u.test(next)) {setState({ phase: 'invalid', total: 0 })}
    else if (sessionId === undefined || epoch === undefined) {setState({ phase: 'stale', total: 0 })}
    else {
      setScope({ sessionId, traceEpoch: epoch, query: next })
      setState({ phase: 'scanning', total: 0 })
    }
  }
  const [previousSession, setPreviousSession] = useState(sessionId)
  if (previousSession !== sessionId) {
    setPreviousSession(sessionId)
    setEditor(undefined)
    setScope(undefined)
    setState(idle)
    setSelection(noSelection)
    setRefresh(undefined)
  } else if (scope && !current) {
    setScope(undefined)
    setSelection(noSelection)
    setState({ phase: 'stale', total: 0 })
  } else if (refresh && open && snapshot !== refresh.previous && snapshot !== undefined) {
    setRefresh(undefined)
    if (sessionId !== undefined && traceEpoch !== undefined) {
      setScope({ sessionId, traceEpoch, query })
      setState({ phase: 'scanning', total: 0 })
    } else {setState({ phase: 'stale', total: 0 })}
  }

  useLayoutEffect(() => {
    if (!scope) {return}
    return () => {
      scan.current?.abort()
      navigation.current?.abort()
      hits.current = []
    }
  }, [scope])

  useEffect(() => {
    if (!scope || !current) {return}
    const controller = new AbortController()
    scan.current = controller
    const timer = setTimeout(() => {
      void scanHistory(api.sessions, scope, controller.signal, (batch, done) => {
        hits.current.push(...batch)
        setState({ phase: done ? 'done' : 'scanning', total: hits.current.length })
      }, scope.from).then((next) => {
        if (controller.signal.aborted || !next) {return}
        continuation.current = next
        setState({ phase: 'paused', total: hits.current.length })
      }).catch((error: unknown) => {
        if (controller.signal.aborted) {return}
        reset()
        setState({ phase: searchNeedsSnapshot(error) ? 'stale' : 'failed', total: 0 })
      })
    }, scope.from ? 0 : 140)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [scope, current])

  const change = (next: string) => {
    setEditor({ sessionId, query: next })
    begin(next, traceEpoch)
  }
  const close = () => {
    reset()
    setState(idle)
    setEditor(undefined)
  }
  const retry = () => {
    if (visibleState.phase === 'stale') {
      reset()
      setRefresh({ previous: snapshot })
      setState({ phase: 'refreshing', total: 0 })
      reload()
    } else if (visibleSelection.failed) {choose(0)}
    else {begin(query, traceEpoch)}
  }
  const continueSearch = () => {
    const from = continuation.current
    if (!current || !scope || !from || visibleState.phase !== 'paused') {return}
    reset()
    setScope({ ...scope, from })
    setState({ phase: 'scanning', total: 0 })
  }
  const choose = (delta: -1 | 0 | 1) => {
    const total = visibleState.total
    if (!current || !scope || total === 0) {return}
    const previous = visibleSelection.pendingIndex ?? visibleSelection.index
    const index = previous < 0 ? (delta === 1 ? 0 : total - 1) : (previous + delta + total) % total
    const hit = hits.current[index]
    if (!hit) {return}
    navigation.current?.abort()
    const controller = new AbortController()
    navigation.current = controller
    setSelection({ ...visibleSelection, pendingIndex: index, failed: false })
    void locateHistoryHit(api.sessions, scope, hit, controller.signal).then((location) => {
      if (!controller.signal.aborted) {setSelection({ index, location })}
    }, (error: unknown) => {
      if (controller.signal.aborted) {return}
      if (searchNeedsSnapshot(error)) {
        reset()
        setState({ phase: 'stale', total: 0 })
      } else {setSelection({ index, failed: true })}
    })
  }
  const leaveLocation = () => {
    navigation.current?.abort()
    setSelection({ index: visibleSelection.index })
  }

  return { open, query, state: visibleState, selection: visibleSelection, segmented: scope?.from !== undefined, continueSearch, show: () => {if (!open) {change('')}}, change, close, retry, choose, leaveLocation }
}
