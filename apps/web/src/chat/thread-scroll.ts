export interface ViewportMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  upwardKey?: boolean
}

export interface ThreadScrollState {
  pinned: boolean
  jumping: boolean
  showJump: boolean
}

export type JumpScrollMode = 'none' | 'instant' | 'smooth'

export interface JumpTransition {
  state: ThreadScrollState
  scrollMode: JumpScrollMode
}

export interface SubmitScrollTransition {
  state: ThreadScrollState
  scrollMode: Exclude<JumpScrollMode, 'none'>
}

export const threadScrollThresholds = {
  /** Within this distance of the trailing edge, scrolling down re-pins to live updates. */
  repinDistance: 32,
  /** Beyond this distance from the trailing edge while unpinned, show the jump-to-latest pill. */
  showJumpDistance: 64,
  /** Movement larger than subpixel rounding counts as deliberate scroll. */
  upwardEpsilon: 2,
} as const

export function distanceToBottom(metrics: ViewportMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight)
}

export function canScrollThread(metrics: ViewportMetrics): boolean {
  return metrics.scrollHeight - metrics.clientHeight > threadScrollThresholds.upwardEpsilon
}

export function initialThreadScrollState(): ThreadScrollState {
  return { pinned: true, jumping: false, showJump: false }
}

export function onSessionChange(): ThreadScrollState {
  return initialThreadScrollState()
}

/**
 * Reacts immediately to an upward reader gesture (wheel up, touch drag down, upward key)
 * so incoming streaming tokens never pull the viewport away from history.
 */
export function onUpwardIntent(_state: ThreadScrollState, metrics: ViewportMetrics): ThreadScrollState {
  if (!canScrollThread(metrics)) {return initialThreadScrollState()}
  const dist = distanceToBottom(metrics)
  return {
    pinned: false,
    jumping: false,
    showJump: dist > threadScrollThresholds.showJumpDistance,
  }
}

/** A fold can move the browser's anchor farther than the net height loss. Growth alone
 * isn't evidence of reflow: the reader may be moving up as the next line arrives. */
export function isLayoutScroll(previous: ViewportMetrics | null, current: ViewportMetrics): boolean {
  if (!previous || (previous.upwardKey && scrolledUp(previous, current))) {return false}
  const shrank = current.scrollHeight < previous.scrollHeight - threadScrollThresholds.upwardEpsilon
  return shrank || (current.clientHeight !== previous.clientHeight
    && current.scrollTop >= previous.scrollTop - threadScrollThresholds.upwardEpsilon)
}

function scrolledUp(previous: ViewportMetrics | null, current: ViewportMetrics): boolean {
  return previous !== null && current.scrollTop < previous.scrollTop - threadScrollThresholds.upwardEpsilon
    && distanceToBottom(current) > threadScrollThresholds.upwardEpsilon
}

/**
 * Updates reading lock state from viewport scroll events while distinguishing genuine
 * reader scrolling from streaming content growing at the trailing edge.
 */
export function onViewportScroll(
  state: ThreadScrollState,
  previous: ViewportMetrics | null,
  current: ViewportMetrics,
): ThreadScrollState {
  if (isLayoutScroll(previous, current)) {return onContentResize(state, current)}
  if (!canScrollThread(current)) {return initialThreadScrollState()}
  const dist = distanceToBottom(current)
  if (scrolledUp(previous, current)) {return onUpwardIntent(state, current)}

  if (state.jumping) {
    if (dist <= threadScrollThresholds.repinDistance) {
      return { pinned: true, jumping: false, showJump: false }
    }
    return { pinned: true, jumping: true, showJump: false }
  }

  const movedDown = previous === null || current.scrollTop > previous.scrollTop + threadScrollThresholds.upwardEpsilon
  // The first frames of a trip into history can still be within rounding distance of the tail.
  const reachedBottom = dist <= threadScrollThresholds.upwardEpsilon && previous !== null && dist < distanceToBottom(previous)
  if (dist <= threadScrollThresholds.repinDistance && (state.pinned || movedDown || reachedBottom)) {
    return { pinned: true, jumping: false, showJump: false }
  }

  if (state.pinned) {
    const grewAtBottom = previous !== null
      && Math.abs(current.scrollTop - previous.scrollTop) <= threadScrollThresholds.upwardEpsilon
      && current.scrollHeight > previous.scrollHeight
    if (grewAtBottom) {return state}
  }

  return {
    pinned: false,
    jumping: false,
    showJump: dist > threadScrollThresholds.showJumpDistance,
  }
}

/**
 * Re-evaluates pill visibility when content resizes without ever stealing an unpinned
 * reader's scroll position.
 */
export function onContentResize(state: ThreadScrollState, metrics: ViewportMetrics, previous: ViewportMetrics | null = null): ThreadScrollState {
  if (!canScrollThread(metrics)) {return initialThreadScrollState()}
  if (state.pinned && (isLayoutScroll(previous, metrics) || !scrolledUp(previous, metrics))) {return state}
  return onUpwardIntent(state, metrics)
}

/** Returns to the trailing edge when the reader clicks the jump-to-latest pill. */
export function onJumpToBottom(
  _state: ThreadScrollState,
  metrics: ViewportMetrics,
): JumpTransition {
  if (!canScrollThread(metrics)) {
    return { state: initialThreadScrollState(), scrollMode: 'none' }
  }
  const dist = distanceToBottom(metrics)
  if (dist <= threadScrollThresholds.upwardEpsilon) {
    return { state: initialThreadScrollState(), scrollMode: 'none' }
  }
  if (dist <= threadScrollThresholds.repinDistance) {
    return { state: initialThreadScrollState(), scrollMode: 'instant' }
  }
  return {
    state: { pinned: true, jumping: true, showJump: false },
    scrollMode: 'smooth',
  }
}

/** Re-pins the thread when the user submits a new prompt, even if scrolled up into history. */
export function onPromptSubmitted(
  _state: ThreadScrollState,
  metrics: ViewportMetrics,
): SubmitScrollTransition {
  if (!canScrollThread(metrics) || distanceToBottom(metrics) <= threadScrollThresholds.repinDistance) {
    return { state: initialThreadScrollState(), scrollMode: 'instant' }
  }
  return {
    state: { pinned: true, jumping: true, showJump: false },
    scrollMode: 'smooth',
  }
}

/** Clears the in-flight jump flag once smooth scrolling finishes. */
export function onJumpSettled(state: ThreadScrollState, metrics: ViewportMetrics): ThreadScrollState {
  if (!state.jumping) {return state}
  if (!canScrollThread(metrics) || distanceToBottom(metrics) <= threadScrollThresholds.repinDistance) {
    return initialThreadScrollState()
  }
  return { pinned: true, jumping: false, showJump: false }
}

export function shouldAutoFollow(state: ThreadScrollState): boolean {
  return state.pinned
}
