import { translator } from '../i18n/translate'
import type { Locale, Translate } from '../i18n/translate'

const minute = 60
const hour = 60 * minute
const day = 24 * hour

/** A session's age as a short column: now, 12m, 3h, 4d, then a date. */
export function relativeSessionTime(updatedAt: number, now = Date.now(), t: Translate = translator('en'), locale: Locale = 'en'): string {
  const seconds = Math.max(0, Math.round((now - updatedAt) / 1000))
  if (seconds < minute) {return t('time.now')}
  if (seconds < hour) {return t('time.minutes', { count: Math.floor(seconds / minute) })}
  if (seconds < day) {return t('time.hours', { count: Math.floor(seconds / hour) })}
  if (seconds < 7 * day) {return t('time.days', { count: Math.floor(seconds / day) })}
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' }).format(updatedAt)
}
