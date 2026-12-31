import { createSessionView, messageCount } from '@bangent/sdk'
import type { SessionSnapshot, SessionView } from '@bangent/sdk'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { EdgePosition, EdgeStatus } from './history-edge'
import { measurePosition, pagePrefix, scrollTopForPosition } from './reading-position'
import type { ReadingPage } from './reading-position'
import type { SessionSyncController } from './use-session'

type Edge = 'start' | 'end'
type Request = { edge: Edge; snapshot: SessionSnapshot; version: string; first: number }
/** What was on screen just before a page read at the start lands, to put back where it was. */
type Anchor = Request & { fromBottom: number; position: ReturnType<typeof measurePosition> }
type Failure = { edge: Edge; snapshot: SessionSnapshot; version: string }
export type WindowEdge = { at: EdgePosition; status: EdgeStatus; enabled: boolean; load: () => void }

/**
 * The one stretch of transcript the page shows. It is the live tail, or, after a reading position far back is restored,
 * that restored stretch: it grows backward from its start and forward from its end until it meets the tail and joins it.
 * A page read at the start keeps whatever is on screen where it was.
 */
export function useTranscriptWindow({ transcript, base, snapshot, version, before, reading, loadEarlier, loadLater, scrollRef, placeAt, resetToTail, detach, paused }: {
  transcript: SessionView | undefined
  base: number
  snapshot: SessionSnapshot | undefined
  version: string | undefined
  before: string | null | undefined
  reading: { page: ReadingPage | undefined; restoring: boolean; extendPage: (previous: ReadingPage, next: ReadingPage) => void; release: () => void }
  loadEarlier: RefObject<SessionSyncController['loadEarlier']>
  loadLater: RefObject<SessionSyncController['loadLater']>
  scrollRef: RefObject<HTMLDivElement | null>
  placeAt: (top: number, mode: 'lock' | 'preserve') => void
  resetToTail: () => void
  detach: (value: boolean) => void
  paused: boolean
}) {
  const restored = reading.page
  const restoredEnd = restored ? restored.base + messageCount(restored.messages) : 0
  const apart = restored !== undefined && restoredEnd < base
  const restoredView = useMemo(() => apart && restored ? createSessionView({ messages: restored.messages }) : undefined, [apart, restored])
  const joined = useMemo(() => {
    if (!transcript || !restored || apart || restored.base >= base) {return transcript}
    return { ...transcript, messages: [...pagePrefix(restored.messages, base - restored.base), ...transcript.messages] }
  }, [transcript, restored, apart, base])
  const first = restored ? Math.min(base, restored.base) : base

  const [request, setRequest] = useState<Request>()
  const [failure, setFailure] = useState<Failure>()
  const startRead = useRef<Request | undefined>(undefined)
  const anchor = useRef<Anchor | undefined>(undefined)
  const current = <T extends { snapshot: SessionSnapshot; version: string }>(value: T | undefined) =>
    value && value.snapshot === snapshot && value.version === version ? value : undefined
  const loading = current(request)?.edge
  const failed = current(failure)?.edge
  const canPage = before !== null && before !== undefined

  const read = (edge: Edge) => {
    const node = scrollRef.current
    const extending = restored && restored.base < base ? restored : undefined
    if (loading || !node || !snapshot || !version || (edge === 'end' && !extending)) {return}
    const next: Request = { edge, snapshot, version, first }
    if (edge === 'start') {startRead.current = next}
    setRequest(next)
    setFailure(undefined)
    const pending = edge === 'start' ? loadEarlier.current(version, extending) : extending ? loadLater.current(version, extending) : Promise.resolve(undefined)
    void pending.then((result) => {
      const port = scrollRef.current
      if (startRead.current === next) {
        startRead.current = undefined
        // Measured now, not at the request: the reader may have scrolled while the page was on its way.
        if (port && result && result.kind !== 'failed') {anchor.current = { ...next, fromBottom: port.scrollHeight - port.scrollTop, position: measurePosition(port) }}
      }
      if (result?.kind === 'restored' && extending) {reading.extendPage(extending, result.page)}
      if (result?.kind === 'failed') {setFailure({ edge, snapshot, version })}
      setRequest((value) => value === next ? undefined : value)
    })
  }

  useLayoutEffect(() => {
    const node = scrollRef.current
    const held = anchor.current
    if (!node || !held) {return}
    if (held.snapshot !== snapshot || held.version !== version) {anchor.current = undefined; return}
    if (held.first === first) {return}
    const top = held.position && scrollTopForPosition(node, held.position)
    placeAt(top ?? node.scrollHeight - held.fromBottom, 'preserve')
    anchor.current = undefined
  }, [first, scrollRef, snapshot, version, placeAt])

  // A window shown alone that goes away without joining the tail (the jump, a send, a replaced transcript) lands on the tail.
  const apartSession = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const dropped = apartSession.current !== undefined && apartSession.current === snapshot?.session.id && !apart && restored === undefined
    apartSession.current = apart ? snapshot?.session.id : undefined
    detach(apart)
    if (dropped) {resetToTail()}
  }, [apart, restored, detach, resetToTail, snapshot])

  const edge = (side: Edge, snapshot: SessionSnapshot, version: string, index: number): WindowEdge => ({
    at: { snapshot, version, index },
    status: loading === side ? 'loading' : failed === side ? 'failed' : 'idle',
    enabled: !reading.restoring && !paused && loading === undefined && failed !== side,
    load: () => read(side),
  })

  return {
    view: restoredView ?? joined,
    base: first,
    /** The restored stretch is shown alone: the live tail is below it, not yet loaded into it. */
    apart,
    start: canPage && snapshot && version && first > 0 ? edge('start', snapshot, version, first) : undefined,
    end: canPage && snapshot && version && apart ? edge('end', snapshot, version, restoredEnd) : undefined,
    /** Drops a restored stretch that has not reached the tail, for the tail; `false` if there is none. */
    leave: () => {
      if (!apart) {return false}
      startRead.current = undefined
      anchor.current = undefined
      reading.release()
      return true
    },
    /** Forgets a pending start anchor: the reader moved to the tail. */
    forget: () => {
      startRead.current = undefined
      anchor.current = undefined
    },
  }
}
