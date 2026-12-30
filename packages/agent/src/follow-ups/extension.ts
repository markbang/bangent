import type { ContextEvent, ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import type { Static } from 'typebox'
import { toolLanguage } from '../pi/tool-language'
import { isPullRequest } from './checks'
import { hasReceipt } from './receipts'
import { continuous } from './store'
import type { Change, FollowUps, Job, Plan } from './store'
import { firstDue, formatDue } from './time'

const parameters = Type.Object({
  action: Type.Enum(['list', 'pause', 'resume', 'cancel', 'reminder', 'digest', 'ci', 'ci_until_green'] as const),
  id: Type.Optional(Type.String({ description: 'Exact follow-up id from list, for pause, resume, cancel or changing the time of an existing digest.' })),
  language: Type.Optional(Type.Enum(['zh', 'en'] as const)),
  text: Type.Optional(Type.String({ maxLength: 500, description: 'One-time reminder text, in the user’s language. No secrets.' })),
  delayMinutes: Type.Optional(Type.Integer({ minimum: 1 })),
  at: Type.Optional(Type.String({ description: 'One-time RFC3339 timestamp with offset, instead of delayMinutes.' })),
  daily: Type.Optional(Type.String({ description: 'Project digest only: HH:mm, 24-hour local clock.' })),
  timeZone: Type.Optional(Type.String({ description: 'IANA zone. Defaults to the chat device zone.' })),
  repo: Type.Optional(Type.String({ description: 'GitHub owner/repo.' })),
  pr: Type.Optional(Type.Integer({ minimum: 1 })),
}, { additionalProperties: false })

export function deviceZone(value: unknown) {
  if (typeof value !== 'string' || value.length > 80) {return undefined}
  try {
    formatDue(Date.now(), value)
    return value
  } catch {return undefined}
}

type Schedule = { plan: Plan; due: number }
const reply = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} })

function schedule(input: Static<typeof parameters> & { language: Plan['language'] }, zone: string | null, canCheck: boolean, now: number): Schedule {
  const { text, daily, repo, pr, delayMinutes, at, language } = input
  const timeZone = input.timeZone ?? zone ?? 'UTC'
  if (input.action === 'ci' || input.action === 'ci_until_green') {
    if (!canCheck) {throw new Error('CI watches require the owner account and a remote sandbox with GitHub CLI.')}
    if (!repo || !pr || !isPullRequest(repo, pr) || daily || delayMinutes || at || text) {throw new Error('CI requires only owner/repo and a positive PR number.')}
    const ci = { repo, pr, language, expires: now + 86_400_000 }
    return { plan: input.action === 'ci' ? { kind: 'ci', ...ci } : { kind: 'ci_until_green', ...ci, notified: [] }, due: now }
  }
  if (repo || pr) {throw new Error('Only CI watches accept repo and pr.')}
  if (input.action === 'digest') {
    if (!daily || text || !(zone || input.timeZone)) {throw new Error('A project digest needs daily and a known time zone, not a custom task.')}
    return { plan: { kind: 'digest', daily, timeZone, language }, due: firstDue(now, { ...input, timeZone }) }
  }
  if (!text?.trim() || daily) {throw new Error('A reminder needs text and one time: delayMinutes or at.')}
  return { plan: { kind: 'reminder', text: text.trim(), language, timeZone }, due: firstDue(now, { ...input, timeZone }) }
}

function describe(plan: Plan, due: number, language = plan.language) {
  const zh = language === 'zh'
  switch (plan.kind) {
    case 'ci': return `${plan.repo}#${plan.pr} · ${zh ? '每两分钟检查 CI，最长 24 小时' : 'Check CI every two minutes for up to 24 hours'}`
    case 'ci_until_green': return `${plan.repo}#${plan.pr} · ${zh ? '每两分钟只读检查，最长 24 小时。失败后继续跟踪，直到当前提交的必跑检查全部通过。不合并。' : 'Read-only every two minutes for up to 24 hours. Keep watching after failures until all required checks pass on the current commit. Never merge.'}`
    case 'digest': return `${zh ? '有新回复时，将同项目其他私聊的标题和摘录保存到此对话' : 'Save titles and excerpts here when other private project chats have new replies'} · ${plan.daily} ${plan.timeZone}`
    case 'reminder': {
      const date = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', { timeZone: plan.timeZone, dateStyle: 'medium', timeStyle: 'medium', hour12: false })
      return `${date.format(due)} · ${plan.timeZone}\n${plan.text}`
    }
  }
}

function confirmation(action: Change, { plan, due }: Job, now: number, language: Plan['language']) {
  const zh = language === 'zh'
  const title = {
    pause: zh ? '暂停跟进？' : 'Pause follow-up?',
    resume: zh ? '恢复跟进？' : 'Resume follow-up?',
    cancel: zh ? '取消这项安排？' : 'Cancel follow-up?',
  }[action]
  let message = describe(plan, due, language)
  if (action !== 'cancel' && plan.kind === 'ci_until_green') {
    message = `${plan.repo}#${plan.pr} · ` + (plan.expires <= now
      ? (zh ? '已到 24 小时上限。恢复后只发送到期通知。' : 'The 24-hour watch expired. Resuming only sends the expiry notice.')
      : (zh ? '暂停不延长 24 小时上限。恢复后只读检查最新提交，不合并。' : 'Pausing does not extend the 24-hour limit. Resume checks only the latest commit. No merge.'))
  } else if (action !== 'cancel' && plan.kind === 'digest') {
    message += zh ? '。恢复后从下一个发送时间继续，不补发。' : '. Resume at the next scheduled time without backfilling.'
  }
  return { title, message }
}

const forModel = (message: ContextEvent['messages'][number]) => message.role !== 'custom' || message.customType !== 'bangent-follow-up'

export function followUpExtension(store: FollowUps, sessionId: () => string, redact: (text: string) => string, remote: boolean): ExtensionFactory {
  return pi => {
    pi.on('context', event => {
      const messages = event.messages.filter(forModel)
      if (messages.length !== event.messages.length) {return { messages }}
    })
    // Pi builds summaries from the session file, bypassing the normal context hook.
    pi.on('session_before_compact', ({ preparation }) => {
      preparation.messagesToSummarize = preparation.messagesToSummarize.filter(forModel)
      preparation.turnPrefixMessages = preparation.turnPrefixMessages.filter(forModel)
    })
    pi.on('session_before_tree', ({ preparation }) => {
      const entries = preparation.entriesToSummarize
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i]
        if (entry.type === 'custom_message' && entry.customType === 'bangent-follow-up') {entries.splice(i, 1)}
      }
    })
    pi.registerTool({
      name: 'follow_up', label: 'Follow-up', parameters,
      description: 'Manage reminders, daily project chat digests and read-only GitHub PR watches in this private chat. Use ci for a one-time result when CI finishes. Use ci_until_green only when explicitly asked to keep watching until required checks pass. Never merges or reruns checks. List also returns the current device time and zone.',
      promptSnippet: 'Schedule, list or cancel follow-ups. Pause or resume a daily project digest or continuing CI watch.',
      promptGuidelines: [
        'Ask which PR if unclear. For “CI 跑完告诉我” use ci once. For “盯到必跑检查全绿” use ci_until_green. Never silently change or replace an existing watch.',
        'To change a digest time, use digest with its existing id and the new daily time. Do not cancel and recreate it.',
        'Only make changes on explicit user request. List first to get exact ids, current state and local time. Pause/resume only digest or ci_until_green. Pausing preserves the original 24-hour watch limit. Cancel removes the schedule. Set language to match the user. Never claim success without a confirmed tool result.',
      ],
      async execute(_call, input, signal, _update, ctx) {
        const session = sessionId()
        const context = store.context(session)
        if (!context) {throw new Error('Use an unarchived private chat for follow-ups.')}
        const now = Date.now()
        const delivered = (delivery: string) => hasReceipt(ctx.sessionManager.getEntries(), delivery)
        const { action } = input
        if (action === 'list') {
          const items = store.visible(session, delivered).map(({ id, due, plan, paused }) => ({
            id, description: describe(plan, due, input.language), kind: plan.kind, ...(continuous(plan) && { paused }),
            ...(plan.kind === 'ci_until_green' && { expires: formatDue(plan.expires, context.zone ?? 'UTC') }),
          }))
          return reply(JSON.stringify({ now: formatDue(now, context.zone ?? 'UTC'), deviceZone: context.zone, items }))
        }
        const language = toolLanguage(ctx, input.language)
        const confirm = async (title: string, message: string) => await ctx.ui.confirm(title, message, { signal }) && !signal?.aborted && sessionId() === session
        if (action === 'pause' || action === 'resume' || action === 'cancel') {
          const item = store.visible(session, delivered).find(job => job.id === input.id)
          if (!item) {throw new Error('No such follow-up in this chat. List active follow-ups first.')}
          if (action !== 'cancel' && (!continuous(item.plan) || item.paused === (action === 'pause'))) {
            throw new Error('This follow-up cannot be changed that way. List follow-ups to check the current state.')
          }
          const { title, message } = confirmation(action, item, now, language)
          if (!await confirm(title, message)) {return reply('Not confirmed. No changes made.')}
          if (!store.change(session, item.id, item.version, action, delivered)) {throw new Error('Follow-up changed or ended. No changes made. List follow-ups again.')}
          return reply({ pause: 'Paused.', resume: 'Resumed.', cancel: 'Cancelled.' }[action])
        }
        if (action === 'digest' && input.id !== undefined) {
          const item = store.list(session).find(job => job.id === input.id)
          if (item?.plan.kind !== 'digest') {throw new Error('No such digest in this chat. List follow-ups first.')}
          const { plan, due } = schedule({ ...input, language: input.language ?? item.plan.language }, item.plan.timeZone, false, now)
          if (plan.kind !== 'digest') {throw new Error('Expected a digest.')}
          const title = language === 'zh' ? '更改日报时间？' : 'Change digest time?'
          const description = describe(plan, due, language)
          if (!await confirm(title, description)) {return reply('Not confirmed. No changes made.')}
          if (!store.change(session, item.id, item.version, plan, delivered)) {throw new Error('Follow-up changed or ended. List follow-ups again.')}
          return reply(`Updated ${item.id}: ${description}`)
        }
        const { plan, due } = schedule({ ...input, language }, context.zone, !!context.admin && remote, now)
        if (plan.kind === 'reminder') {plan.text = redact(plan.text)}
        const description = describe(plan, due)
        if (!await confirm(plan.language === 'zh' ? '在此对话提醒？' : 'Schedule in this chat?', description)) {return reply('Not confirmed. No changes made.')}
        const id = store.add(session, plan, due)
        return reply(`Scheduled ${id}: ${description}`)
      },
    })
  }
}
