import type { ModelUsage, ProjectUsage, UsageDay, UsageReport, UsageTotals } from '@bangent/protocol'

const dayMs = 24 * 60 * 60_000
/** Every current time zone's offset is a whole number of these, so a bucket never straddles midnight. */
const bucketMs = 15 * 60_000
export type Group = { bucket: number; provider: string; model: string; cwd: string; input: number; output: number; cache_read: number; cache_write: number; cost: number; calls: number }

const zero = (): UsageTotals => ({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, calls: 0 })

function add(totals: UsageTotals, group: Group): void {
  totals.tokens.input += group.input
  totals.tokens.output += group.output
  totals.tokens.cacheRead += group.cache_read
  totals.tokens.cacheWrite += group.cache_write
  totals.tokens.total += group.input + group.output + group.cache_read + group.cache_write
  totals.cost += group.cost
  totals.calls += group.calls
}

const byTokens = (a: UsageTotals, b: UsageTotals) => b.tokens.total - a.tokens.total

export function dayFormat(timeZone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  return (ms) => {
    const parts = Object.fromEntries(format.formatToParts(ms).map((part) => [part.type, part.value]))
    return `${parts.year}-${parts.month}-${parts.day}`
  }
}

/** Heatmap: this week (Sunday first) and the 52 before it. */
export function usageReport(timeZone: string, now: number, project: (path: string) => string, query: (bucket: number, start: number, end: number) => Iterable<Group>): UsageReport {
  const dayOf = dayFormat(timeZone)
  const to = dayOf(now)
  const today = Date.parse(to)
  const from = new Date(today - (new Date(today).getUTCDay() + 52 * 7) * dayMs).toISOString().slice(0, 10)
  const total = zero()
  const days = new Map<string, UsageDay>()
  const models = new Map<string, ModelUsage>()
  const projects = new Map<string, ProjectUsage>()
  const dates = new Map<number, string>()
  for (const group of query(bucketMs, Date.parse(from) - dayMs, now + dayMs)) {
    let date = dates.get(group.bucket)
    if (date === undefined) {dates.set(group.bucket, (date = dayOf(group.bucket * bucketMs)))}
    if (date < from || date > to) {continue}
    add(total, group)
    const day = days.get(date) ?? { date, ...zero() }
    days.set(date, day)
    add(day, group)
    const modelKey = `${group.provider}/${group.model}`
    const model = models.get(modelKey) ?? { provider: group.provider, model: group.model, ...zero() }
    models.set(modelKey, model)
    add(model, group)
    const id = project(group.cwd)
    const entry = projects.get(id) ?? { project: id, ...zero() }
    projects.set(id, entry)
    add(entry, group)
  }
  return {
    timeZone, from, to, total,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    models: [...models.values()].sort(byTokens),
    projects: [...projects.values()].sort(byTokens),
  }
}
