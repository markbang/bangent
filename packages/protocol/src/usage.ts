import type { TokenTotals } from './sessions'

/** What a span of model calls added up to. `calls` counts each reply, summary or tool call that reported usage. */
export type UsageTotals = { tokens: TokenTotals; cost: number; calls: number }

/** One calendar day in the report's time zone, `YYYY-MM-DD`. */
export type UsageDay = UsageTotals & { date: string }

export type ModelUsage = UsageTotals & { provider: string; model: string }

/** `project` is the project id a session's directory shows as (`.` is the workspace root, an absolute path one outside it). */
export type ProjectUsage = UsageTotals & { project: string }

/**
 * `GET /api/usage?tz=<IANA zone>`: every model call of the account's sessions, deleted ones included, from `from` to `to`
 * inclusive (the 53 calendar weeks that end this week). `days` lists only days with calls, oldest first; `models` and
 * `projects` are sorted by tokens, largest first.
 */
export type UsageReport = {
  timeZone: string
  from: string
  to: string
  total: UsageTotals
  days: Array<UsageDay>
  models: Array<ModelUsage>
  projects: Array<ProjectUsage>
}
