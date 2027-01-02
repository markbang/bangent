import { useEffect, useState } from 'react'
import { translator } from '../i18n/translate'
import type { Locale, Translate } from '../i18n/translate'

const minute = 60
const hour = 60 * minute
const day = 24 * hour

// Reuse ICU formatters across the rail, recent sessions and clock ticks. Only two locales exist.
const formats: Partial<Record<Locale, { day: Intl.DateTimeFormat; month: Intl.DateTimeFormat; title: Intl.DateTimeFormat }>> = {}
function sessionFormats(locale: Locale) {
  const language = locale === 'zh' ? 'zh-CN' : 'en-US'
  return formats[locale] ??= {
    day: new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }),
    month: new Intl.DateTimeFormat(language, { year: 'numeric', month: 'long' }),
    title: new Intl.DateTimeFormat(language, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }),
  }
}

export const sessionMonth = (time: number, locale: Locale) => sessionFormats(locale).month.format(time)

export const sessionTimeTickMs = 30_000

export type SessionTimeDisplay = {
  label: string
  title: string | undefined
}

export type SessionClockDocument = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>

export type SessionClockOptions = {
  now?: () => number
  tickMs?: number
  scheduleInterval?: (callback: () => void, ms: number) => () => void
  document?: SessionClockDocument
}

/** A session's age as a short column: now, 12m, 3h, 4d, then a date. */
export function relativeSessionTime(updatedAt: number, now = Date.now(), t: Translate = translator('en'), locale: Locale = 'en'): string {
  const seconds = Math.max(0, Math.round((now - updatedAt) / 1000))
  if (seconds < minute) {return t('time.now')}
  if (seconds < hour) {return t('time.minutes', { count: Math.floor(seconds / minute) })}
  if (seconds < day) {return t('time.hours', { count: Math.floor(seconds / hour) })}
  if (seconds < 7 * day) {return t('time.days', { count: Math.floor(seconds / day) })}
  return sessionFormats(locale).day.format(updatedAt)
}

/** Full local timestamp for the session-time hover tooltip; call only after mount so SSR and hydration never drift across timezones. */
export function formatSessionTimeTitle(updatedAt: number, locale: Locale = 'en'): string {
  return sessionFormats(locale).title.format(updatedAt)
}

/**
 * Session time text and hover tooltip for rendering. While `now` is undefined (SSR and the client's first hydration frame),
 * both fields stay deterministic and timezone-free so React never sees a hydration mismatch.
 */
export function sessionTimePresentation(
  updatedAt: number,
  now: number | undefined,
  t: Translate = translator('en'),
  locale: Locale = 'en',
): SessionTimeDisplay {
  if (now === undefined) {return { label: '', title: undefined }}
  return {
    label: relativeSessionTime(updatedAt, now, t, locale),
    title: formatSessionTimeTitle(updatedAt, locale),
  }
}

/**
 * Drives the session list clock: emits the current timestamp immediately on subscribe, ticks on `tickMs` while visible,
 * pauses while hidden, and refreshes immediately when the tab becomes visible again.
 */
export function subscribeSessionClock(
  onTick: (now: number) => void,
  options: SessionClockOptions = {},
): () => void {
  const getNow = options.now ?? (() => Date.now())
  const tickMs = options.tickMs ?? sessionTimeTickMs
  const scheduleInterval = options.scheduleInterval ?? ((callback: () => void, ms: number) => {
    const timer = setInterval(callback, ms)
    return () => clearInterval(timer)
  })
  const doc = 'document' in options ? options.document : (typeof document === 'undefined' ? undefined : document)

  let stopTimer: (() => void) | undefined

  const clear = () => {
    if (stopTimer !== undefined) {
      stopTimer()
      stopTimer = undefined
    }
  }

  const emit = () => {
    onTick(getNow())
  }

  const arm = () => {
    clear()
    if (doc?.visibilityState === 'hidden') {return}
    stopTimer = scheduleInterval(emit, tickMs)
  }

  const onVisibilityChange = () => {
    if (!doc) {return}
    if (doc.visibilityState === 'visible') {
      emit()
      arm()
    } else {
      clear()
    }
  }

  emit()
  arm()
  doc?.addEventListener('visibilitychange', onVisibilityChange)

  return () => {
    clear()
    doc?.removeEventListener('visibilitychange', onVisibilityChange)
  }
}

/** Current time for session list labels: undefined during SSR/hydration, then immediately refreshed on mount and visibility return. */
export function useSessionNow(): number | undefined {
  const [now, setNow] = useState<number | undefined>(undefined)
  useEffect(() => subscribeSessionClock(setNow), [])
  return now
}
