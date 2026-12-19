import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import {
  distanceToBottom,
  initialThreadScrollState,
  isLayoutScroll,
  onContentResize,
  onJumpSettled,
  onJumpToBottom,
  onPromptSubmitted,
  onSessionChange,
  onUpwardIntent,
  onViewportScroll,
  shouldAutoFollow,
  threadScrollThresholds,
} from './thread-scroll'
import type { ThreadScrollState, ViewportMetrics } from './thread-scroll'

const reducedMotionQuery = '(prefers-reduced-motion: reduce)'

function readViewportMetrics(node: HTMLDivElement): ViewportMetrics {
  return {
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }
}

function resolveScrollBehavior(mode: 'smooth' | 'instant'): ScrollBehavior {
  if (mode === 'instant') {return 'auto'}
  if (typeof window !== 'undefined' && window.matchMedia(reducedMotionQuery).matches) {return 'auto'}
  return 'smooth'
}

/** Keeps the scroll container strictly locked when reading history, and pinned to bottom while following live output. */
export function useStickToBottom(sessionId: string | undefined, messages: unknown, streaming: unknown, bash: unknown, asks: number, pending: number) {
  const ref = useRef<HTMLDivElement>(null)
  const sessionRef = useRef(sessionId)
  const stateRef = useRef<ThreadScrollState>(initialThreadScrollState())
  const lastMetricsRef = useRef<ViewportMetrics | null>(null)
  // ResizeObserver also samples scroll metrics, but does not acknowledge a user scroll.
  const lastScrollTop = useRef(0)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const content = useRef<ResizeObserver | null>(null)
  const [jumpState, setJumpState] = useState<{ session: string | undefined; showJump: boolean }>({ session: sessionId, showJump: false })
  const showJump = jumpState.session === sessionId ? jumpState.showJump : false

  const clearSettleTimer = () => {
    if (settleTimerRef.current !== undefined) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = undefined
    }
  }

  // The content's bottom is not the live tail: reaching it is not following, and the way back is the jump.
  const detached = useRef(false)

  const commit = (proposed: ThreadScrollState) => {
    const next = detached.current ? { pinned: false, jumping: false, showJump: true } : proposed
    stateRef.current = next
    const activeSession = sessionRef.current
    setJumpState((prev) => (prev.session === activeSession && prev.showJump === next.showJump ? prev : { session: activeSession, showJump: next.showJump }))
    return next
  }

  // A layout update can see a reader's movement before the browser dispatches scroll.
  const readBeforeFollow = (node: HTMLDivElement) => {
    const metrics = readViewportMetrics(node)
    const next = onContentResize(stateRef.current, metrics, lastMetricsRef.current)
    if (shouldAutoFollow(stateRef.current) && next.pinned) {return metrics}
    clearSettleTimer()
    // A resize without movement is already accounted for. Keep any pending scroll delta for onScroll.
    if (next.pinned || lastMetricsRef.current?.scrollTop === metrics.scrollTop) {lastMetricsRef.current = metrics}
    commit(next)
  }

  const settleJump = () => {
    clearSettleTimer()
    const node = ref.current
    if (!node || !stateRef.current.jumping) {return}
    const metrics = readBeforeFollow(node)
    if (!metrics) {return}
    if (distanceToBottom(metrics) > threadScrollThresholds.repinDistance) {
      node.scrollTop = node.scrollHeight
    }
    const settled = readViewportMetrics(node)
    lastMetricsRef.current = settled
    lastScrollTop.current = settled.scrollTop
    commit(onJumpSettled(stateRef.current, settled))
  }

  const followBottom = (node: HTMLDivElement, mode: 'smooth' | 'instant') => {
    const behavior = resolveScrollBehavior(mode)
    if (behavior === 'auto') {
      clearSettleTimer()
      node.scrollTop = node.scrollHeight
      lastMetricsRef.current = readViewportMetrics(node)
      lastScrollTop.current = node.scrollTop
      if (stateRef.current.jumping) {
        commit({ pinned: true, jumping: false, showJump: false })
      }
      return
    }
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
    clearSettleTimer()
    settleTimerRef.current = setTimeout(settleJump, 450)
  }

  const syncAfterContentUpdate = () => {
    const node = ref.current
    if (node && readBeforeFollow(node)) {
      followBottom(node, stateRef.current.jumping ? 'smooth' : 'instant')
    }
  }
  const syncOnChange = useEffectEvent(syncAfterContentUpdate)

  // The follow state belongs to the session, not the container it shares with the last one.
  useLayoutEffect(() => {
    sessionRef.current = sessionId
    detached.current = false
    clearSettleTimer()
    stateRef.current = onSessionChange()
    const node = ref.current
    if (node) {
      node.scrollTop = node.scrollHeight
      lastMetricsRef.current = readViewportMetrics(node)
      lastScrollTop.current = node.scrollTop
    } else {
      lastMetricsRef.current = null
      lastScrollTop.current = 0
    }
  }, [sessionId])

  useLayoutEffect(() => {
    syncOnChange()
  }, [messages, streaming, bash, asks, pending])

  const handleUpwardIntent = useEffectEvent(() => {
    const node = ref.current
    if (!node) {return}
    clearSettleTimer()
    const metrics = readViewportMetrics(node)
    // Supersede the native smooth scroll without replaying a delta the browser may already have applied.
    if (stateRef.current.jumping) {node.scrollTo({ top: metrics.scrollTop, behavior: 'instant' })}
    lastMetricsRef.current = metrics
    commit(onUpwardIntent(stateRef.current, metrics))
  })

  const handleScrollEnd = useEffectEvent(() => {
    settleJump()
  })

  useEffect(() => {
    const node = ref.current
    if (!node) {return}
    let touchStartY: number | null = null
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {handleUpwardIntent()}
    }
    const onTouchStart = (event: TouchEvent) => {
      touchStartY = event.touches[0]?.clientY ?? null
    }
    const onTouchMove = (event: TouchEvent) => {
      const currentY = event.touches[0]?.clientY
      if (touchStartY !== null && currentY !== undefined && currentY - touchStartY > 4) {
        handleUpwardIntent()
      }
    }
    const onTouchEnd = () => {
      touchStartY = null
    }
    const onScrollEnd = () => {
      handleScrollEnd()
    }
    node.addEventListener('wheel', onWheel, { passive: true })
    node.addEventListener('touchstart', onTouchStart, { passive: true })
    node.addEventListener('touchmove', onTouchMove, { passive: true })
    node.addEventListener('touchend', onTouchEnd, { passive: true })
    node.addEventListener('touchcancel', onTouchEnd, { passive: true })
    node.addEventListener('scrollend', onScrollEnd)
    return () => {
      clearSettleTimer()
      node.removeEventListener('wheel', onWheel)
      node.removeEventListener('touchstart', onTouchStart)
      node.removeEventListener('touchmove', onTouchMove)
      node.removeEventListener('touchend', onTouchEnd)
      node.removeEventListener('touchcancel', onTouchEnd)
      node.removeEventListener('scrollend', onScrollEnd)
    }
  }, [sessionId])

  const notePageUp = (target: EventTarget | null) => {
    const node = ref.current
    const previous = lastMetricsRef.current
    if (!node || !previous || !stateRef.current.pinned || previous.scrollTop <= threadScrollThresholds.upwardEpsilon) {return}
    // A click in plain text leaves focus on body. The caret still identifies the scrollport.
    const selection = window.getSelection()
    if (!selection?.isCollapsed || (target !== node && !(target === document.body && node.contains(selection.anchorNode)))) {return}
    // Only the next sample can confirm movement; a key alone never unlocks the thread.
    lastMetricsRef.current = { ...previous, upwardKey: true }
  }

  const onScroll = () => {
    const node = ref.current
    if (!node) {return}
    const current = readViewportMetrics(node)
    const changed = Math.abs(current.scrollTop - lastScrollTop.current) > 0.5
    lastScrollTop.current = current.scrollTop
    const previous = lastMetricsRef.current
    const next = onViewportScroll(stateRef.current, previous, current)
    lastMetricsRef.current = current
    if (!next.jumping) {clearSettleTimer()}
    const settled = commit(next)
    // A resize can dispatch scroll before the observer, with no more tokens to follow.
    if (settled.pinned && !settled.jumping && isLayoutScroll(previous, current)) {
      if (distanceToBottom(current) > threadScrollThresholds.upwardEpsilon) {followBottom(node, 'instant')}
      return
    }
    if (changed && !settled.jumping) {return settled.pinned}
  }

  const scrollToTurn = (top: number) => {
    const node = ref.current
    if (!node) {return}
    const metrics = readViewportMetrics(node)
    if (top < metrics.scrollHeight - metrics.clientHeight - threadScrollThresholds.upwardEpsilon) {
      clearSettleTimer()
      lastMetricsRef.current = metrics
      commit(onUpwardIntent(stateRef.current, metrics))
    }
    node.scrollTo({ top, behavior: resolveScrollBehavior('smooth') })
  }

  const placeAt = (top: number, mode: 'lock' | 'preserve') => {
    const node = ref.current
    if (!node) {return}
    if (mode === 'preserve' && shouldAutoFollow(stateRef.current)) {
      syncAfterContentUpdate()
      return
    }
    clearSettleTimer()
    node.scrollTop = top
    const metrics = readViewportMetrics(node)
    lastMetricsRef.current = metrics
    lastScrollTop.current = metrics.scrollTop
    commit(mode === 'lock' ? onUpwardIntent(stateRef.current, metrics) : onContentResize(stateRef.current, metrics))
  }

  /** Marks whether the bottom of the content is the live tail; while it is not, nothing follows it. */
  const detach = (value: boolean) => {
    if (detached.current === value) {return}
    detached.current = value
    const node = ref.current
    if (value || !node) {
      commit(stateRef.current)
      return
    }
    const metrics = readViewportMetrics(node)
    lastMetricsRef.current = metrics
    commit(distanceToBottom(metrics) <= threadScrollThresholds.repinDistance ? initialThreadScrollState() : onContentResize({ pinned: false, jumping: false, showJump: true }, metrics))
  }

  const resetToTail = () => {
    commit(initialThreadScrollState())
    if (ref.current) {followBottom(ref.current, 'instant')}
  }

  const toBottom = () => {
    const node = ref.current
    if (!node) {return}
    const metrics = readViewportMetrics(node)
    const { state: next, scrollMode } = onJumpToBottom(stateRef.current, metrics)
    lastMetricsRef.current = metrics
    commit(next)
    if (scrollMode !== 'none') {
      followBottom(node, scrollMode)
    }
  }

  const scrollOnSend = () => {
    const node = ref.current
    if (!node) {
      stateRef.current = initialThreadScrollState()
      return
    }
    const metrics = readViewportMetrics(node)
    const { state: next, scrollMode } = onPromptSubmitted(stateRef.current, metrics)
    lastMetricsRef.current = metrics
    commit(next)
    followBottom(node, scrollMode)
  }

  /** Follows the bottom when pinned and content grows (e.g. streaming or images decoding); never steals scroll when locked. */
  const observeContent = (node: HTMLDivElement | null) => {
    content.current?.disconnect()
    content.current = null
    if (!node) {return}
    const observer = new ResizeObserver(syncAfterContentUpdate)
    observer.observe(node)
    const scroll = ref.current
    if (scroll) {observer.observe(scroll)}
    content.current = observer
  }
  useEffect(() => () => content.current?.disconnect(), [])
  const isLocked = () => !stateRef.current.pinned && !stateRef.current.jumping
  return { ref, onScroll, notePageUp, showJump, toBottom, scrollOnSend, scrollToTurn, observeContent, isLocked, placeAt, resetToTail, detach }
}
