import { describe, expect, test } from 'bun:test'
import {
  distanceToBottom,
  initialThreadScrollState,
  onContentResize,
  onJumpSettled,
  onJumpToBottom,
  onPromptSubmitted,
  onSessionChange,
  onUpwardIntent,
  onViewportScroll,
  shouldAutoFollow,
  threadScrollThresholds,
} from '../src/chat/thread-scroll'

describe('thread scroll state machine', () => {
  test('starts pinned at bottom and stays pinned while streaming grows content at the bottom edge', () => {
    let state = initialThreadScrollState()
    expect(shouldAutoFollow(state)).toBe(true)
    expect(state.showJump).toBe(false)

    const atBottom = { scrollTop: 900, scrollHeight: 1500, clientHeight: 600 }
    const grew = { scrollTop: 900, scrollHeight: 1680, clientHeight: 600 }
    state = onViewportScroll(state, atBottom, grew)
    expect(state).toEqual({ pinned: true, jumping: false, showJump: false })
    expect(shouldAutoFollow(state)).toBe(true)
  })

  test('unlocks immediately on upward scroll intent and refuses to steal scroll during subsequent streaming', () => {
    const bottom = { scrollTop: 900, scrollHeight: 1500, clientHeight: 600 }
    let state = onUpwardIntent(initialThreadScrollState(), bottom)
    expect(state).toEqual({ pinned: false, jumping: false, showJump: false })
    expect(shouldAutoFollow(state)).toBe(false)

    // Small upward scroll (20px): still unlocked, pill stays hidden below threshold.
    const nudgedUp = { scrollTop: 880, scrollHeight: 1500, clientHeight: 600 }
    state = onViewportScroll(state, bottom, nudgedUp)
    expect(state).toEqual({ pinned: false, jumping: false, showJump: false })

    // Streaming appends 120px below the reader: stays locked (not auto-followed) and reveals pill once past threshold.
    const streamed = { scrollTop: 880, scrollHeight: 1620, clientHeight: 600 }
    state = onContentResize(state, streamed)
    expect(distanceToBottom(streamed)).toBe(140)
    expect(state).toEqual({ pinned: false, jumping: false, showJump: true })
    expect(shouldAutoFollow(state)).toBe(false)

    // Even if a scroll event fires without downward movement, unpinned state never re-pins.
    state = onViewportScroll(state, streamed, streamed)
    expect(state).toEqual({ pinned: false, jumping: false, showJump: true })
  })

  test('a content update sees an upward move even before the scroll event', () => {
    const bottom = { scrollTop: 891, scrollHeight: 1570, clientHeight: 679 }
    const reading = { ...bottom, scrollTop: 154 }
    const locked = onContentResize(initialThreadScrollState(), reading, bottom)
    expect(locked).toEqual({ pinned: false, jumping: false, showJump: true })
    expect(onViewportScroll(locked, reading, reading)).toEqual(locked)
    expect(onContentResize(locked, { ...reading, scrollHeight: 1700 }, reading)).toEqual(locked)

    const collapsed = { ...bottom, scrollTop: 700, scrollHeight: 1379 }
    const pinned = onContentResize(initialThreadScrollState(), collapsed, bottom)
    expect(shouldAutoFollow(pinned)).toBe(true)
    expect(shouldAutoFollow(onContentResize(pinned, { ...bottom, scrollTop: 700 }, collapsed))).toBe(true)
  })

  test('layout compensation keeps the existing follow or reading intent whichever callback runs first', () => {
    const bottom = { scrollTop: 5730, scrollHeight: 6276, clientHeight: 546 }
    for (const changed of [
      { scrollTop: 5735, scrollHeight: 6276, clientHeight: 346 }, // shorter viewport
      { scrollTop: 5423, scrollHeight: 5916, clientHeight: 346 }, // shorter and wider
      { scrollTop: 5590, scrollHeight: 6202, clientHeight: 546 }, // folds above and below the anchor
    ]) {
      const following = initialThreadScrollState()
      expect(onViewportScroll(following, bottom, changed)).toEqual(following)
      expect(onContentResize(following, changed, bottom)).toEqual(following)

      const before = { ...bottom, scrollTop: bottom.scrollTop - 400 }
      const after = { ...changed, scrollTop: changed.scrollTop - 400 }
      const reading = onUpwardIntent(following, before)
      expect(onViewportScroll(reading, before, after)).toEqual(reading)
      expect(onContentResize(reading, after, before)).toEqual(reading)
    }
  })

  test('a page key only overrides simultaneous reflow once the viewport really moves up', () => {
    const following = initialThreadScrollState()
    const bottom = { scrollTop: 900, scrollHeight: 1500, clientHeight: 600, upwardKey: true }
    for (const moved of [
      { scrollTop: 555, scrollHeight: 1140, clientHeight: 400 },
      { scrollTop: 862, scrollHeight: 1480, clientHeight: 600 },
    ]) {
      const reading = onUpwardIntent(following, moved)
      expect(onViewportScroll(following, bottom, moved)).toEqual(reading)
      expect(onContentResize(following, moved, bottom)).toEqual(reading)
    }
    for (const idle of [bottom, { ...bottom, clientHeight: 400 }, { ...bottom, scrollTop: 880, scrollHeight: 1480 }]) {
      expect(onViewportScroll(following, bottom, idle)).toEqual(following)
      expect(onContentResize(following, idle, bottom)).toEqual(following)
    }
  })

  test('a small upward move still takes over even alongside a new line of output', () => {
    const bottom = { scrollTop: 891, scrollHeight: 1570, clientHeight: 679 }
    for (const growth of [0, 24]) {
      const moved = { ...bottom, scrollTop: 870, scrollHeight: bottom.scrollHeight + growth }
      const following = initialThreadScrollState()
      expect(shouldAutoFollow(onContentResize(following, moved, bottom))).toBe(false)
      expect(shouldAutoFollow(onViewportScroll(following, bottom, moved))).toBe(false)
    }
  })

  test('a pending scroll or the first tiny step cannot re-pin an explicit trip into history', () => {
    const bottom = { scrollTop: 900, scrollHeight: 1500, clientHeight: 600 }
    const started = onUpwardIntent(initialThreadScrollState(), bottom)
    const first = { ...bottom, scrollTop: 898 }
    expect(onViewportScroll(started, bottom, bottom)).toEqual(started)
    expect(onViewportScroll(started, bottom, first)).toEqual(started)
    expect(shouldAutoFollow(onViewportScroll(started, first, bottom))).toBe(true)
  })

  test('re-pins when the reader scrolls back down within the repin threshold', () => {
    let state = { pinned: false, jumping: false, showJump: true }
    const mid = { scrollTop: 400, scrollHeight: 1500, clientHeight: 600 }
    const nearBottom = { scrollTop: 1500 - 600 - threadScrollThresholds.repinDistance, scrollHeight: 1500, clientHeight: 600 }
    state = onViewportScroll(state, mid, nearBottom)
    expect(state).toEqual({ pinned: true, jumping: false, showJump: false })
    expect(shouldAutoFollow(state)).toBe(true)
  })

  test('collapsing content at the bottom does not falsely unlock reading', () => {
    const beforeCollapse = { scrollTop: 1000, scrollHeight: 1600, clientHeight: 600 }
    const afterCollapse = { scrollTop: 700, scrollHeight: 1300, clientHeight: 600 }
    const state = onViewportScroll(initialThreadScrollState(), beforeCollapse, afterCollapse)
    expect(state).toEqual({ pinned: true, jumping: false, showJump: false })
  })

  test('jump-to-bottom smoothly returns, hides pill immediately, and aborts if user scrolls up mid-flight', () => {
    const history = { scrollTop: 100, scrollHeight: 1800, clientHeight: 600 }
    const started = onJumpToBottom({ pinned: false, jumping: false, showJump: true }, history)
    expect(started).toEqual({
      state: { pinned: true, jumping: true, showJump: false },
      scrollMode: 'smooth',
    })

    // Mid-flight downward progress keeps jumping active and pill hidden.
    const halfway = { scrollTop: 650, scrollHeight: 1800, clientHeight: 600 }
    const flying = onViewportScroll(started.state, history, halfway)
    expect(flying).toEqual({ pinned: true, jumping: true, showJump: false })

    // User scrolls back up mid-flight -> immediately cancels jump and unlocks.
    const aborted = onViewportScroll(flying, halfway, { scrollTop: 580, scrollHeight: 1800, clientHeight: 600 })
    expect(aborted).toEqual({ pinned: false, jumping: false, showJump: true })

    // Reaching bottom settles the jump cleanly.
    const landed = onViewportScroll(flying, halfway, { scrollTop: 1190, scrollHeight: 1800, clientHeight: 600 })
    expect(landed).toEqual({ pinned: true, jumping: false, showJump: false })

    // Fallback scrollend settlement clears jumping as well.
    expect(onJumpSettled(flying, { scrollTop: 1200, scrollHeight: 1800, clientHeight: 600 })).toEqual({
      pinned: true,
      jumping: false,
      showJump: false,
    })
  })

  test('submitting a new prompt re-pins to bottom even when reading history', () => {
    const readingHistory = { scrollTop: 120, scrollHeight: 2000, clientHeight: 600 }
    const submitted = onPromptSubmitted({ pinned: false, jumping: false, showJump: true }, readingHistory)
    expect(submitted).toEqual({
      state: { pinned: true, jumping: true, showJump: false },
      scrollMode: 'smooth',
    })
    expect(shouldAutoFollow(submitted.state)).toBe(true)

    // Near bottom uses instant re-pin without unnecessary smooth flight.
    const near = { scrollTop: 1390, scrollHeight: 2000, clientHeight: 600 }
    expect(onPromptSubmitted({ pinned: false, jumping: false, showJump: false }, near)).toEqual({
      state: { pinned: true, jumping: false, showJump: false },
      scrollMode: 'instant',
    })
  })

  test('switching sessions resets the scroll lock cleanly', () => {
    expect(onSessionChange()).toEqual({ pinned: true, jumping: false, showJump: false })
  })
})
