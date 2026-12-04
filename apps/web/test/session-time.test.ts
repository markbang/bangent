import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import {
  formatSessionTimeTitle,
  relativeSessionTime,
  sessionTimePresentation,
  sessionTimeTickMs,
  subscribeSessionClock,
  useSessionNow,
} from '../src/chat/session-time'
import type { SessionClockDocument } from '../src/chat/session-time'
import { translator } from '../src/i18n/translate'
import type { Locale } from '../src/i18n/translate'

const now = Date.UTC(2026, 10, 29, 12, 0, 0)

function createFakeDocument(initialState: DocumentVisibilityState = 'visible') {
  let state: DocumentVisibilityState = initialState
  const listeners = new Set<EventListenerOrEventListenerObject>()
  const doc: SessionClockDocument = {
    get visibilityState() {
      return state
    },
    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (type === 'visibilitychange' && listener) {listeners.add(listener)}
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (type === 'visibilitychange' && listener) {listeners.delete(listener)}
    },
  }
  const setVisibility = (next: DocumentVisibilityState) => {
    state = next
    for (const listener of listeners) {
      if (typeof listener === 'function') {listener(new Event('visibilitychange'))}
      else {listener.handleEvent(new Event('visibilitychange'))}
    }
  }
  return { doc, setVisibility, listenerCount: () => listeners.size }
}

function createFakeIntervals() {
  let nextId = 1
  const active = new Map<number, { callback: () => void; ms: number }>()
  const scheduleInterval = (callback: () => void, ms: number) => {
    const id = nextId++
    active.set(id, { callback, ms })
    return () => {
      active.delete(id)
    }
  }
  const fireAll = () => {
    for (const entry of Array.from(active.values())) {entry.callback()}
  }
  return {
    scheduleInterval,
    fireAll,
    activeCount: () => active.size,
    delays: () => [...active.values()].map((entry) => entry.ms),
  }
}

function SessionTimeProbe({ updatedAt, locale }: { updatedAt: number; locale: Locale }) {
  const clock = useSessionNow()
  const display = sessionTimePresentation(updatedAt, clock, translator(locale), locale)
  return createElement('span', { 'data-testid': 'session-time', title: display.title }, display.label)
}

describe('session time', () => {
  test('reads as a short, monotonic age', () => {
    expect(relativeSessionTime(now - 20_000, now)).toBe('now')
    expect(relativeSessionTime(now - 12 * 60_000, now)).toBe('12m')
    expect(relativeSessionTime(now - 3 * 60 * 60_000, now)).toBe('3h')
    expect(relativeSessionTime(now - 4 * 24 * 60 * 60_000, now)).toBe('4d')

    const zh = translator('zh')
    expect(relativeSessionTime(now - 20_000, now, zh, 'zh')).toBe('刚刚')
    expect(relativeSessionTime(now - 12 * 60_000, now, zh, 'zh')).toBe('12 分钟')
    expect(relativeSessionTime(now - 3 * 60 * 60_000, now, zh, 'zh')).toBe('3 小时')
    expect(relativeSessionTime(now - 4 * 24 * 60 * 60_000, now, zh, 'zh')).toBe('4 天')
  })

  test('a session from another week shows its date', () => {
    expect(relativeSessionTime(now - 10 * 24 * 60 * 60_000, now)).toMatch(/Nov/)
  })

  test('clock refreshes immediately on mount, ticks every 30s, pauses when hidden, and refreshes immediately on visibility return', () => {
    let current = now
    const ticks: Array<number> = []
    const fakeDoc = createFakeDocument('visible')
    const timers = createFakeIntervals()

    const unsubscribe = subscribeSessionClock((value) => ticks.push(value), {
      now: () => current,
      scheduleInterval: timers.scheduleInterval,
      document: fakeDoc.doc,
    })

    // Immediate fresh baseline on mount and armed on 30s cadence.
    expect(ticks).toEqual([now])
    expect(timers.activeCount()).toBe(1)
    expect(timers.delays()).toEqual([sessionTimeTickMs])
    expect(fakeDoc.listenerCount()).toBe(1)

    // 30s tick advances the baseline.
    current += sessionTimeTickMs
    timers.fireAll()
    expect(ticks).toEqual([now, now + 30_000])

    // Hiding the tab pauses the background timer.
    fakeDoc.setVisibility('hidden')
    expect(timers.activeCount()).toBe(0)

    // Returning to visible after 2 minutes refreshes immediately without waiting 30s, and re-arms the 30s interval.
    current += 120_000
    fakeDoc.setVisibility('visible')
    expect(ticks).toEqual([now, now + 30_000, now + 150_000])
    expect(timers.activeCount()).toBe(1)
    expect(timers.delays()).toEqual([sessionTimeTickMs])

    // Subsequent mount later reads the current clock rather than any module-load timestamp.
    current += 90_000
    const laterTicks: Array<number> = []
    const unsubscribeLater = subscribeSessionClock((value) => laterTicks.push(value), {
      now: () => current,
      scheduleInterval: timers.scheduleInterval,
      document: fakeDoc.doc,
    })
    expect(laterTicks).toEqual([now + 240_000])

    unsubscribe()
    unsubscribeLater()
    expect(timers.activeCount()).toBe(0)
    expect(fakeDoc.listenerCount()).toBe(0)

    // Visibility changes after cleanup emit nothing.
    current += 60_000
    fakeDoc.setVisibility('visible')
    expect(ticks).toHaveLength(3)
    expect(laterTicks).toHaveLength(1)
  })

  test('SSR and first hydration render omit timezone-sensitive tooltip and relative text, then populate after mount', () => {
    const crossDayTimestamp = Date.UTC(2026, 10, 19, 20, 0, 0)
    expect(sessionTimePresentation(crossDayTimestamp, undefined, translator('en'), 'en')).toEqual({
      label: '',
      title: undefined,
    })
    expect(sessionTimePresentation(crossDayTimestamp, undefined, translator('zh'), 'zh')).toEqual({
      label: '',
      title: undefined,
    })

    const mounted = sessionTimePresentation(now - 5 * 60_000, now, translator('en'), 'en')
    expect(mounted.label).toBe('5m')
    expect(mounted.title).toBe(formatSessionTimeTitle(now - 5 * 60_000, 'en'))

    const ssrHtml = renderToString(createElement(SessionTimeProbe, { updatedAt: crossDayTimestamp, locale: 'en' }))
    expect(ssrHtml).toBe('<span data-testid="session-time"></span>')
    expect(ssrHtml).not.toContain('title=')

    // Verify SSR markup is byte-for-byte identical across server and client timezones even across UTC midnight boundaries.
    const script = [
      "import { createElement } from 'react';",
      "import { renderToString } from 'react-dom/server';",
      "import { sessionTimePresentation, useSessionNow } from './src/chat/session-time.ts';",
      "import { translator } from './src/i18n/translate.ts';",
      'const ts = Date.UTC(2026, 10, 19, 20, 0, 0);',
      'function Probe() {',
      '  const clock = useSessionNow();',
      "  const display = sessionTimePresentation(ts, clock, translator('en'), 'en');",
      "  return createElement('span', { 'data-testid': 'session-time', title: display.title }, display.label);",
      '}',
      'process.stdout.write(renderToString(createElement(Probe)));',
    ].join('\n')

    const outputs = ['UTC', 'America/Los_Angeles', 'Asia/Shanghai'].map((tz) => {
      const result = Bun.spawnSync([process.execPath, '-e', script], {
        cwd: `${import.meta.dir}/..`,
        env: { ...process.env, TZ: tz },
      })
      expect(result.stderr.toString()).toBe('')
      expect(result.exitCode).toBe(0)
      return result.stdout.toString()
    })
    expect(outputs).toEqual([
      '<span data-testid="session-time"></span>',
      '<span data-testid="session-time"></span>',
      '<span data-testid="session-time"></span>',
    ])
  })
})
