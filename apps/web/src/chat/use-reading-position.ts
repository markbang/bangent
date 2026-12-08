import type { SessionSnapshot } from '@bangent/sdk'
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { api } from '../api'
import { fromCall, measurePosition, readingIndex, readingKey, readPosition, readReadingPage, scrollTopForPosition, writePosition } from './reading-position'
import type { ReadingPage, ReadingPosition } from './reading-position'
import type { SessionLoad } from './use-session'

type RestoredPage = ReadingPage & { visit: object; key: string }
type Attempt = { controller: AbortController; timeout: ReturnType<typeof setTimeout>; position: ReadingPosition; page?: RestoredPage }
type Visit = { key?: string; snapshot?: SessionSnapshot | undefined; attempted: boolean; attempt?: Attempt; write?: { timer: ReturnType<typeof setTimeout>; run: () => void } }

function stopAttempt(visit: Visit) {
  const attempt = visit.attempt
  if (!attempt) {return}
  delete visit.attempt
  clearTimeout(attempt.timeout)
  attempt.controller.abort()
}

export function useReadingPosition({ session, owner, snapshot, cached, paused, node, lockAt, resetToTail }: {
  session: string | undefined
  owner: string | undefined
  snapshot: Extract<SessionLoad, { status: 'ready' }> | undefined
  cached: { base: number; view: { messages: ReadingPage['messages'] }; traceEpoch: string | undefined } | undefined
  paused: boolean
  node: RefObject<HTMLDivElement | null>
  lockAt: (top: number) => void
  resetToTail: () => void
}) {
  const marker = useMemo(() => ({ session, owner }), [session, owner])
  const visitRef = useRef<Visit>({ attempted: false })
  const [restored, setRestored] = useState<RestoredPage>()
  const [restoring, setRestoring] = useState<object>()
  // Until a visit has looked for its saved position, nothing may read ahead: it could be about to show another window.
  const [decided, setDecided] = useState<{ marker: object; key: string }>()
  const key = readingKey(owner, session, snapshot?.traceEpoch)
  const page = key && restored?.visit === marker && restored.key === key ? restored : undefined
  const stop = (visit: Visit) => {
    stopAttempt(visit)
    setRestoring(undefined)
  }

  useLayoutEffect(() => {
    const visit: Visit = { attempted: false }
    visitRef.current = visit
    const flush = () => visit.write?.run()
    window.addEventListener('pagehide', flush)
    return () => {
      flush()
      stop(visit)
      window.removeEventListener('pagehide', flush)
    }
  }, [marker])

  const cancel = () => {
    const visit = visitRef.current
    visit.attempted = true
    if (visit.attempt?.page) {setRestored(undefined)}
    stop(visit)
  }

  const restorePosition = useEffectEvent(() => {
    const visit = visitRef.current
    const previous = visit.snapshot
    visit.snapshot = snapshot?.snapshot
    const replaced = previous !== undefined && previous !== visit.snapshot && snapshot?.resetReading
    if (replaced || (visit.key !== undefined && visit.key !== key)) {
      cancel()
      setRestored(undefined)
      if (visit.write) {clearTimeout(visit.write.timer); delete visit.write}
      resetToTail()
    }
    if (key === undefined) {delete visit.key}
    else {visit.key = key}
    if (paused) {
      if (visit.attempt) {cancel()}
      return
    }
    const scroll = node.current
    if (!key || !snapshot || !scroll || !session || !snapshot.traceEpoch) {return}
    const apply = (position: ReadingPosition) => {
      const top = scrollTopForPosition(scroll, position)
      if (top === undefined || top < -2 || top > scroll.scrollHeight - scroll.clientHeight + 2) {
        writePosition(key, undefined)
        resetToTail()
        return false
      }
      lockAt(top)
      return true
    }
    const pending = visit.attempt
    if (pending) {
      if (page && pending.page === page) {
        stop(visit)
        if (!apply(pending.position)) {setRestored(undefined)}
      }
      return
    }
    const decide = () => setDecided((current) => current?.marker === marker && current.key === key ? current : { marker, key })
    if (visit.attempted) {
      decide()
      return
    }
    visit.attempted = true
    decide()
    const position = readPosition(key)
    if (!position) {return}
    const index = readingIndex(position.id)
    if (index === undefined || index >= snapshot.base + snapshot.view.messages.length) {
      writePosition(key, undefined)
      return
    }
    if (index >= snapshot.base) {
      apply(position)
      return
    }
    if (!snapshot.before) {return}
    const controller = new AbortController()
    const timeout = setTimeout(() => stop(visit), 5000)
    const attempt: Attempt = { controller, timeout, position }
    visit.attempt = attempt
    setRestoring(marker)
    const local = cached !== undefined && cached.traceEpoch === snapshot.traceEpoch && index >= cached.base && index < cached.base + cached.view.messages.length
    const base = local ? Math.max(cached.base, index - 8) : 0
    const getPage = local
      ? Promise.resolve(fromCall({ base, messages: cached.view.messages.slice(base - cached.base) }))
      : readReadingPage(api.sessions, session, snapshot.traceEpoch, snapshot.before, index, controller.signal)
    void getPage.then((result) => {
      if (visit.attempt !== attempt) {return}
      if (!result) {
        stop(visit)
        writePosition(key, undefined)
        return
      }
      clearTimeout(attempt.timeout)
      attempt.page = { ...result, key, visit: marker }
      setRestored(attempt.page)
    }, () => {
      if (visit.attempt === attempt) {stop(visit)}
    })
  })

  useLayoutEffect(() => { restorePosition() }, [marker, key, snapshot, paused, page, cached])

  const record = (pinned: boolean, explicit = false) => {
    if (!key || (paused && !explicit) || visitRef.current.key !== key) {return}
    const visit = visitRef.current
    const position = pinned || !node.current ? undefined : measurePosition(node.current)
    if (!pinned && !position) {return}
    if (visit.write) {clearTimeout(visit.write.timer)}
    const run = () => {
      if (visit.write) {clearTimeout(visit.write.timer); delete visit.write}
      writePosition(key, position)
    }
    visit.write = { timer: setTimeout(run, 120), run }
  }

  const extendPage = (previous: ReadingPage, next: ReadingPage) => {
    setRestored((current) => current && current === previous ? { ...current, ...next } : current)
  }

  /** Leaves the restored window for the live tail. */
  const release = () => {
    cancel()
    setRestored(undefined)
  }

  const undecided = key !== undefined && (decided?.marker !== marker || decided.key !== key)
  return { page, restoring: restoring === marker || undecided, extendPage, cancel, release, record }
}
