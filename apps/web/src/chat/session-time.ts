const minute = 60
const hour = 60 * minute
const day = 24 * hour

const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

/** A session's age as a short column: now, 12m, 3h, 4d, then a date. */
export function relativeSessionTime(updatedAt: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - updatedAt) / 1000))
  if (seconds < minute) {return 'now'}
  if (seconds < hour) {return `${Math.floor(seconds / minute)}m`}
  if (seconds < day) {return `${Math.floor(seconds / hour)}h`}
  if (seconds < 7 * day) {return `${Math.floor(seconds / day)}d`}
  return dateFormat.format(updatedAt)
}
