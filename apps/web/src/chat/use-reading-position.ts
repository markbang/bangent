import { messageCount } from '@bangent/sdk'
import type { SessionSnapshot } from '@bangent/sdk'
import { useRouter } from '@tanstack/react-router'
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { api } from '../api'
import { currentLogin } from '../api-fetch'
import { measurePosition, readingIndex, readingKey, readPosition, readReadingPage, scrollTopForPosition, writePosition } from './reading-position'
import type { ReadingPage, ReadingPosition } from './reading-position'
import type { SessionLoad } from './use-session'

type RestoredPage = ReadingPage & { visit: object; key: string; previewHeight?: number }
type Attempt = { controller: AbortController; timeout: ReturnType<typeof setTimeout>; position: ReadingPosition; page?: RestoredPage }
type Visit = {
  key?: string
  snapshot?: SessionSnapshot | undefined
  attempted: boolean
  attempt?: Attempt
  position?: ReadingPosition | undefined
  timer?: ReturnType<typeof setTimeout>
}

function flush(visit: Visit, measured?: ReadingPosition) {
  const previous = visit.position
  const position = measured ?? previous
  if (!visit.key || (visit.timer === undefined && position?.id === previous?.id && position?.offset === previous?.offset)) {return}
  clearTimeout(visit.timer)
  delete visit.timer
  visit.position = position
  if (currentLogin()()) {writePosition(visit.key, position)}
}

function stopAttempt(visit: Visit) {
  const attempt = visit.attempt
  if (!attempt) {return}
  delete visit.attempt
  clearTimeout(attempt.timeout)
  attempt.controller.abort()
}

export function useReadingPosition({ session, owner, snapshot, cached, paused, node, isLocked, lockAt, resetToTail }: {
  session: string | undefined
  owner: string | undefined
  snapshot: Extract<SessionLoad, { status: 'ready' }> | undefined
  cached: { base: number; view: { messages: ReadingPage['messages'] }; traceEpoch: string | undefined } | undefined
  paused: boolean
  node: RefObject<HTMLDivElement | null>
  isLocked: () => boolean
  lockAt: (top: number) => void
  resetToTail: () => void
}) {
  const router = useRouter()
  const marker = useMemo(() => ({ session, owner }), [session, owner])
  const visitRef = useRef<Visit>({ attempted: false })
  const [restored, setRestored] = useState<RestoredPage>()
  const [restoring, setRestoring] = useState<object>()
  // Until a visit has looked for its saved position, nothing may read ahead: it could be about to show another window.
  const [decided, setDecided] = useState<{ marker: object; key: string }>()
  const source = snapshot ?? cached
  const key = readingKey(owner, session, source?.traceEpoch)
  const page = key && restored?.visit === marker && restored.key === key ? restored : undefined
  const stop = (visit: Visit) => {
    stopAttempt(visit)
    setRestoring(undefined)
  }

  const undecided = key !== undefined && (decided?.marker !== marker || decided.key !== key)
  const awaitingPage = restoring === marker || (cached !== undefined && restoring === cached)
  // Reflow can move the reading edge before scroll fires. Only refresh a confirmed position,
  // and do so before navigation: by layout cleanup the same scrollport can hold another chat.
  const saveOnLeave = useEffectEvent((visit: Visit) => {
    const scroll = node.current
    const reading = visit === visitRef.current && visit.key === key && visit.position && snapshot
      && !paused && !awaitingPage && !undecided && isLocked()
    flush(visit, reading && scroll ? measurePosition(scroll) : undefined)
  })

  useLayoutEffect(() => {
    const visit: Visit = { attempted: false }
    visitRef.current = visit
    const save = () => saveOnLeave(visit)
    const unsubscribe = router.subscribe('onBeforeNavigate', ({ pathChanged }) => { if (pathChanged) {save()} })
    window.addEventListener('pagehide', save)
    return () => {
      unsubscribe()
      window.removeEventListener('pagehide', save)
      flush(visit)
      stop(visit)
    }
  }, [marker, router])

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
      clearTimeout(visit.timer)
      delete visit.timer
      delete visit.position
      resetToTail()
    }
    if (key === undefined) {delete visit.key}
    else {visit.key = key}
    if (paused) {
      if (visit.attempt) {cancel()}
      return
    }
    const scroll = node.current
    if (!key || !source || !scroll || !session || !source.traceEpoch) {return}
    const apply = (position: ReadingPosition) => {
      const top = scrollTopForPosition(scroll, position)
      if (top === undefined || top < -2 || top > scroll.scrollHeight - scroll.clientHeight + 2) {
        writePosition(key, undefined)
        resetToTail()
        return false
      }
      lockAt(top)
      visit.position = position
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
    const position = readPosition(key)
    const index = position && readingIndex(position.id)
    const here = index !== undefined && index >= source.base && index < source.base + messageCount(source.view.messages)
    if (cached && position) {
      if (!here) {setRestoring(cached); return}
      const top = scrollTopForPosition(scroll, position)
      if (top === undefined || top < -2 || top > scroll.scrollHeight) {return}
      // A taller viewport can need rows not in the preview yet. Leave just enough room below the
      // cached text, then check the real extent on arrival unless the reader has already moved.
      if (!page) {
        const height = Math.ceil(top + scroll.clientHeight)
        const short = height > scroll.scrollHeight + 2
        setRestored({ base: cached.base, messages: cached.view.messages, key, visit: marker, ...(short && { previewHeight: height }) })
        if (short) {return}
      }
      lockAt(top)
      if (page?.previewHeight) {return}
      visit.position = position
    }
    visit.attempted = true
    decide()
    setRestoring(undefined)
    if (!position || cached) {return}
    if (here || page?.previewHeight) {
      if (!apply(position)) {setRestored(undefined)}
      return
    }
    if (!snapshot?.before || index === undefined || index >= source.base) {
      writePosition(key, undefined)
      return
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => stop(visit), 5000)
    const attempt: Attempt = { controller, timeout, position }
    visit.attempt = attempt
    setRestoring(marker)
    void readReadingPage(api.sessions, session, source.traceEpoch, snapshot.before, index, controller.signal).then((result) => {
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
    if (cached && !page && position) {
      setRestored({ base: cached.base, messages: cached.view.messages, key, visit: marker })
    }
    if (cached && pinned) {setRestored(undefined)}
    clearTimeout(visit.timer)
    visit.position = position
    visit.timer = setTimeout(() => flush(visit), 120)
  }

  const extendPage = (previous: ReadingPage, next: ReadingPage) => {
    setRestored((current) => current && current === previous ? { ...current, ...next } : current)
  }

  /** Leaves the restored window for the live tail. */
  const release = () => {
    cancel()
    setRestored(undefined)
  }

  const previewHeight = cached ? page?.previewHeight : undefined
  return { page, previewHeight, waiting: awaitingPage && !page, restoring: awaitingPage || undecided, extendPage, cancel, release, record }
}
