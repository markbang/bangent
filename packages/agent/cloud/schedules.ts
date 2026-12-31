import { defineTool } from '@earendil-works/pi-durable'
import { int, obj, opt, str } from '@earendil-works/pi-schema';
import type { Static } from '@earendil-works/pi-schema';
import type { FollowUp, FollowUpAction } from '@bangent/protocol'
import { firstDue, nextDaily } from '../src/follow-ups/time'
import { ClientError } from './contracts';
import type { Env, SessionContext } from './contracts';

const parameters = obj({
  action: str(), id: opt(str()), language: opt(str()), text: opt(str()), delayMinutes: opt(int()), at: opt(str()),
  daily: opt(str()), timeZone: opt(str()), repo: opt(str()), pr: opt(int()),
})
type Input = Static<typeof parameters>
type Watch = { repo: string; pr: number; expires: number }
export type Schedule = { id: string; version: string; paused: boolean; due: number; zh: boolean } & (
  { kind: 'digest'; daily: string; timeZone: string } | { kind: 'reminder'; text: string } | ({ kind: 'ci' | 'ci_until_green'; last?: string } & Watch)
)
export type Schedules = { read(): Promise<Array<Schedule>>; change(input: Input): Promise<Schedule | undefined> }
export function continuous(schedules: Array<Schedule>): Array<FollowUp> {
  return schedules.flatMap<FollowUp>(item => {
    const { id, version, paused } = item
    if (item.kind === 'digest') {return [{ id, version, paused, kind: item.kind, daily: item.daily, timeZone: item.timeZone }]}
    if (item.kind === 'ci_until_green') {return [{ id, version, paused, kind: item.kind, repo: item.repo, pr: item.pr, expires: item.expires }]}
    return []
  })
}

export function changeSchedule(items: Array<Schedule>, input: Input | FollowUpAction, env: Env, zone: string) {
  const { action, id } = input
  const old = items.find(item => item.id === id)
  const now = Date.now()
  if (id && (!old || 'version' in input && input.version !== old.version)) {throw new ClientError('stale-follow-up', 409)}
  const version = crypto.randomUUID()
  if (old && action === 'cancel') {items.splice(items.indexOf(old), 1); return}
  if (old && (action === 'pause' || action === 'resume') && (old.kind === 'digest' || old.kind === 'ci_until_green')) {
    old.version = version
    old.paused = action === 'pause'
    if (!old.paused) {old.due = old.kind === 'digest' ? nextDaily(now, old.daily, old.timeZone) : now}
    return old
  }
  if ('version' in input || old && (old.kind !== 'digest' || action !== 'digest') || !old && items.length >= 32) {throw new ClientError('invalid-follow-up')}
  const base = { id: id ?? crypto.randomUUID(), version, paused: false, zh: input.language === 'zh' }
  const { daily, text, delayMinutes, at, repo, pr, timeZone = zone } = input
  let schedule: Schedule
  if (action === 'digest' && daily && !items.some(item => item.kind === 'digest' && item !== old)) {
    schedule = { ...base, kind: action, daily, timeZone, due: nextDaily(now, daily, timeZone) }
  } else if (action === 'reminder' && text?.trim() && text.length <= 500) {
    schedule = { ...base, kind: action, text, due: firstDue(now, { delayMinutes, at }) }
  } else if ((action === 'ci' || action === 'ci_until_green') && env.GITHUB_TOKEN && repo && validRepo.test(repo) && pr && pr > 0) {
    schedule = { ...base, kind: action, repo, pr, expires: now + 86_400_000, due: now }
  } else {throw new ClientError('invalid-follow-up')}
  if (old) {items.splice(items.indexOf(old), 1)}
  items.push(schedule)
  return schedule
}

export function followUpTool(schedules: Schedules) {
  return defineTool({
    name: 'follow_up', parameters, executionMode: 'sequential',
    description: 'On explicit request only: list, reminder (text and delayMinutes or at RFC3339), digest (daily HH:mm and IANA timeZone), ci or ci_until_green (repo, pr), pause/resume/cancel (id). Read-only CI checks expire after 24 h. List before changing a schedule. Set language zh or en.',
    async execute(input) {
      const value = input.action === 'list' ? { items: await schedules.read(), now: new Date().toISOString() } : await schedules.change(input)
      return { output: [{ type: 'text', text: JSON.stringify(value ?? { cancelled: true }) }] }
    },
  })
}

const validRepo = /^[a-z0-9-]+\/[\w.-]+$/i
export async function github(env: Env, repo: string, path: string): Promise<Response> {
  if (!env.GITHUB_TOKEN || !validRepo.test(repo) || repo.split('/').some(part => /^\.+$/.test(part)) ||
      path && !/^(?:issues|pulls|commits|actions\/runs)(?:\/[\w-]+)*$/.test(path)) {throw new Error('Invalid GitHub resource')}
  const response = await fetch(`https://api.github.com/repos/${repo}${path && `/${path}`}`, {
    redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'User-Agent': 'bangent', Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
  })
  if (!response.ok) {throw new Error(`GitHub HTTP ${response.status}`)}
  return response
}

async function check(env: Env, item: Watch) {
  const pr = await (await github(env, item.repo, `pulls/${item.pr}`)).json<{ head: { sha: string }; state: string }>()
  if (pr.state === 'closed') {return 'closed'}
  const [checks, status] = await Promise.all([
    github(env, item.repo, `commits/${pr.head.sha}/check-runs`).then(response => response.json<{ check_runs: Array<{ conclusion: string | null }>; total_count: number }>()),
    github(env, item.repo, `commits/${pr.head.sha}/status`).then(response => response.json<{ total_count: number; state: string }>()),
  ])
  if (checks.total_count > checks.check_runs.length || checks.check_runs.some(run => !run.conclusion) ||
      status.total_count && status.state === 'pending' || !checks.total_count && !status.total_count) {return 'pending'}
  return checks.check_runs.some(run => !['success', 'neutral', 'skipped'].includes(run.conclusion ?? '')) ||
    status.total_count && status.state !== 'success' ? 'failed' : 'success'
}

export async function fire(env: Env, item: Schedule, info: SessionContext, now: number): Promise<{ message?: string; next?: Schedule }> {
  if (item.kind === 'reminder') {return { message: `${item.zh ? '提醒' : 'Reminder'}: ${item.text}` }}
  if (item.kind === 'digest') {
    const memory = info.memory || (item.zh ? '暂无项目更新。' : 'No project updates.')
    return { message: `${item.zh ? '项目摘要' : 'Project digest'}\n\n${memory.slice(0, 4000)}`, next: { ...item, due: nextDaily(now, item.daily, item.timeZone) } }
  }
  const state = now >= item.expires ? 'expired' : await check(env, item).catch(() => 'unavailable')
  const again = state === 'pending' || state === 'unavailable' || state === 'failed' && item.kind === 'ci_until_green'
  return {
    ...(state !== 'pending' && state !== item.last && { message: `${item.repo} #${item.pr} CI: ${state}` }),
    ...(again && { next: { ...item, due: Math.min(now + 120_000, item.expires), last: state } }),
  }
}

export async function notify(env: Env, sessionId: string, event: string, id: string) {
  if (!env.BANGENT_NOTIFY_URL?.startsWith('https://')) {return}
  await fetch(env.BANGENT_NOTIFY_URL, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id },
    body: JSON.stringify({ sessionId, event, id }),
  }).catch(() => {})
}
