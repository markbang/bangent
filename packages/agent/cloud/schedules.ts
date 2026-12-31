import { defineTool } from '@earendil-works/pi-durable'
import { int, obj, opt, str } from '@earendil-works/pi-schema'
import type { Static } from '@earendil-works/pi-schema'
import type { FollowUp, FollowUpAction } from '@bangent/protocol'
import { isPullRequest } from '../src/follow-ups/checks'
import { noticeLine } from '../src/follow-ups/notice'
import { firstDue, nextDaily } from '../src/follow-ups/time'
import { ClientError } from './contracts'
import type { Env } from './contracts'
import { check, required } from './github'

const day = 86_400_000
const poll = 120_000
const parameters = obj({
  action: str(), id: opt(str()), language: opt(str()), text: opt(str()), delayMinutes: opt(int()), at: opt(str()),
  daily: opt(str()), timeZone: opt(str()), repo: opt(str()), pr: opt(int()),
})
type Input = Static<typeof parameters>
type Digest = { kind: 'digest'; daily: string; timeZone: string; checked?: number }
type Watch = { kind: 'ci' | 'ci_until_green'; repo: string; pr: number; expires: number; notified?: Array<string> }
export type Schedule = { id: string; version: string; paused: boolean; due: number; zh: boolean } & (Digest | { kind: 'reminder'; text: string } | Watch)
export type Schedules = { read(): Promise<Array<Schedule>>; change(input: Input): Promise<Schedule | undefined> }
type Delivery = { message?: string; next?: Schedule }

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
    if (old.paused === (action === 'pause')) {throw new ClientError('stale-follow-up', 409)}
    old.version = version
    old.paused = action === 'pause'
    if (!old.paused) {
      old.due = old.kind === 'digest' ? nextDaily(now, old.daily, old.timeZone) : now
      if (old.kind === 'digest') {old.checked = now}
    }
    return old
  }
  if ('version' in input || old && (old.kind !== 'digest' || action !== 'digest') || !old && items.length >= 32) {throw new ClientError('invalid-follow-up')}
  const base = { id: id ?? crypto.randomUUID(), version, paused: old?.paused ?? false, zh: input.language === 'zh' }
  const { daily, text, delayMinutes, at, repo, pr, timeZone = zone } = input
  let schedule: Schedule
  if (action === 'digest' && daily && !items.some(item => item.kind === 'digest' && item !== old)) {
    schedule = { ...old, ...base, kind: action, daily, timeZone, due: nextDaily(now, daily, timeZone) }
  } else if (action === 'reminder' && text?.trim() && text.length <= 500) {
    schedule = { ...base, kind: action, text, due: firstDue(now, { delayMinutes, at }) }
  } else if ((action === 'ci' || action === 'ci_until_green') && repo && pr && isPullRequest(repo, pr)) {
    if (!env.GITHUB_TOKEN) {throw new ClientError(base.zh ? '未配置 GitHub 访问权限，未启动跟踪。' : 'GitHub access is not configured. Watch not started.')}
    if (items.some(item => 'repo' in item && item.repo.toLowerCase() === repo.toLowerCase() && item.pr === pr)) {throw new ClientError('already-scheduled', 409)}
    schedule = { ...base, kind: action, repo, pr, expires: now + day, due: now }
  } else {throw new ClientError('invalid-follow-up')}
  if (old) {items.splice(items.indexOf(old), 1)}
  items.push(schedule)
  return schedule
}

export function followUpTool(schedules: Schedules) {
  return defineTool({
    name: 'follow_up', parameters, executionMode: 'sequential',
    description: 'On explicit request only: list, reminder (text and delayMinutes or at RFC3339), digest (new replies from other private project chats, daily HH:mm and IANA timeZone), ci (one result) or ci_until_green (only when asked to keep watching required checks; repo, pr), pause/resume/cancel (id). Read-only CI checks expire after 24 h. List before changing a schedule. Set language zh or en.',
    async execute(input) {
      const value = input.action === 'list' ? { items: await schedules.read(), now: new Date().toISOString() } : await schedules.change(input)
      return { output: [{ type: 'text', text: JSON.stringify(value ?? { cancelled: true }) }] }
    },
  })
}

function line(raw: string, limit: number) {
  const safe = noticeLine(raw).replaceAll(/\bsk-[\w-]{12,}|(?:token|password|secret|api[_-]?key)["']\s*:\s*["']?\S+/gi, '[redacted]')
  const chars = Array.from(safe.replaceAll(/\s+/g, ' '))
  return chars.length > limit ? `${chars.slice(0, limit - 1).join('')}…` : chars.join('')
}

async function digest(env: Env, item: Schedule & Digest, sessionId: string, now: number): Promise<Delivery> {
  const since = item.checked ?? now - day
  const due = nextDaily(now, item.daily, item.timeZone)
  const computer = env.COMPUTER.getByName('owner')
  const replies = await computer.digest?.(sessionId, since).catch(() => undefined)
  if (!replies) {return { next: { ...item, due: computer.digest ? Math.min(now + poll, due) : due, checked: since } }}
  const seen = new Set<string>()
  const lines = [item.zh ? '项目日报' : 'Project digest']
  for (const { id, title, excerpt, at } of replies) {
    if (id === sessionId || seen.has(id) || !Number.isFinite(at) || at <= since || at > now) {continue}
    const text = line(excerpt, 240)
    if (!text) {continue}
    lines.push(line(title, 100) || (item.zh ? '未命名对话' : 'Untitled chat'), text)
    seen.add(id)
    if (seen.size === 3) {break}
  }
  return { next: { ...item, due, checked: now }, ...(seen.size && { message: lines.join('\n') }) }
}

async function watch(env: Env, item: Schedule & Watch, now: number): Promise<Delivery> {
  const { repo, pr, zh, expires } = item
  const label = `CI · ${repo}#${pr} · `
  const expired = { message: label + (zh ? '已到 24 小时上限，未确认检查通过。' : 'Watch expired after 24 hours without confirming success.') }
  if (now >= expires) {return expired}
  const next = { ...item, due: Math.min(now + poll, expires) }
  if (item.kind === 'ci') {
    const state = await check(env, repo, pr).catch(() => 'unavailable' as const)
    if (Date.now() >= expires) {return expired}
    if (state === 'pending') {return { next }}
    const messages = {
      unavailable: zh ? '无法读取检查，已停止跟踪。请检查 GitHub 权限。' : 'Could not read checks. Watch stopped. Check GitHub access.',
      closed: zh ? 'PR 已关闭，已停止跟踪。' : 'PR closed. Watch stopped.',
      failed: zh ? '有检查未通过。' : 'Not all checks passed.',
      success: zh ? '检查通过。' : 'Checks passed.',
    }
    return { message: label + messages[state] }
  }
  const result = await required(env, repo, pr)
  if (Date.now() >= expires) {return expired}
  if (result === 'pending') {return { next }}
  if (result === 'unavailable') {
    return { message: label + (zh ? '无法核实必跑检查，已停止跟踪。请检查 GitHub 权限和检查规则。' : 'Could not verify required checks. Watch stopped. Check GitHub access and check rules.') }
  }
  const prefix = `${label}${result.head.slice(0, 12)} · `
  if (result.state === 'failed') {
    if (item.notified?.includes(result.head)) {return { next }}
    next.notified = [...(item.notified ?? []), result.head]
    const heading = prefix + (zh ? '有必跑检查未通过，继续跟踪。' : 'A required check did not pass. Still watching.')
    const failures = result.failures.map(({ name, link }) => `• ${line(name, 100)}${link ? `\n${link}` : ''}`)
    return { message: [heading, ...failures].join('\n'), next }
  }
  const messages = {
    passed: zh ? '必跑检查全部通过。未执行合并。' : 'All required checks passed. No merge performed.',
    closed: zh ? 'PR 已关闭，未确认必跑检查全部通过。已停止跟踪。' : 'PR closed before all required checks could be verified. Watch stopped.',
    merged: zh ? 'PR 已合并，未确认必跑检查全部通过。已停止跟踪。' : 'PR merged before all required checks could be verified. Watch stopped.',
    none: zh ? '目标分支未设置必跑检查，已停止跟踪。' : 'The target branch has no required checks. Watch stopped.',
  }
  return { message: prefix + messages[result.state] }
}

export async function fire(env: Env, item: Schedule, sessionId: string, now: number): Promise<Delivery> {
  if (item.kind === 'reminder') {return { message: `${item.zh ? '提醒' : 'Reminder'}: ${item.text}` }}
  if (item.kind === 'digest') {return digest(env, item, sessionId, now)}
  return watch(env, item, now)
}

export async function notify(env: Env, sessionId: string, event: string, id: string) {
  if (!env.BANGENT_NOTIFY_URL?.startsWith('https://')) {return}
  await fetch(env.BANGENT_NOTIFY_URL, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id },
    body: JSON.stringify({ sessionId, event, id }),
  }).catch(() => {})
}
