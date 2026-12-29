import { recentProjectReplies } from '../pi/recent-reply'
import type { ProjectBrief } from '../projects/project-brief'
import type { PiService } from '../service'
import type { SessionStore } from '../sessions/session-store'
import type { Job, Plan } from './store'

async function digest(brief: ProjectBrief, id: string, now: number, redact: (text: string) => string, zh: boolean, signal: AbortSignal) {
  const replies = await recentProjectReplies(brief, id, redact, signal)
  const excerpts = replies.flatMap(([reply]) => {
    if (!reply || reply.at < now - 86_400_000) {return []}
    const text = reply.text.replaceAll(/\s+/g, ' ')
    return [`• ${text.length > 240 ? `${text.slice(0, 239)}…` : text}`]
  })
  if (!excerpts.length) {return zh ? '项目日报 · 过去 24 小时没有其他近期对话的新回复。' : 'Project digest · No new replies in other recent chats in the last 24 hours.'}
  return [zh ? '项目日报 · 最近 24 小时的回复摘录' : 'Project digest · Reply excerpts from the last 24 hours', ...excerpts].join('\n')
}

async function watch(plan: Extract<Plan, { kind: 'ci_until_green' }>, cwd: string, pi: PiService, now: number, signal: AbortSignal) {
  const zh = plan.language === 'zh'
  const label = `CI · ${plan.repo}#${plan.pr}`
  const expired = `${label} · ${zh ? '已到 24 小时上限，未确认必跑检查全部通过。' : 'Watch expired after 24 hours without confirming all required checks passed.'}`
  const remaining = plan.expires - Math.max(now, Date.now())
  if (remaining <= 0) {return expired}
  const deadline = AbortSignal.timeout(remaining)
  const result = await pi.followUp.required(cwd, plan.repo, plan.pr, AbortSignal.any([signal, deadline]))
  if (deadline.aborted || Date.now() >= plan.expires) {return expired}
  if (result === 'pending') {return undefined}
  if (result === 'unavailable') {return `${label} · ${zh ? '无法核实必跑检查，已停止跟踪。请检查沙箱的 gh 登录、仓库权限和检查规则。' : 'Could not verify required checks. Watch stopped. Check sandbox gh authentication, repository access and check rules.'}`}
  const prefix = `${label} · ${result.head.slice(0, 12)} · `
  switch (result.state) {
    case 'failed': {
      if (plan.notified.includes(result.head)) {return undefined}
      const heading = prefix + (zh ? '有必跑检查未通过，继续跟踪。' : 'A required check did not pass. Still watching.')
      const lines = result.failures.flatMap(({ name, link }) => {
        const label = `• ${pi.redact(name)}`
        return link && pi.redact(link) === link ? [label, link] : [label]
      })
      return { reporting: result.head, text: [heading, ...lines].join('\n') }
    }
    case 'passed': return prefix + (zh ? '必跑检查全部通过。未执行合并。' : 'All required checks passed. No merge performed.')
    case 'closed': return prefix + (zh ? 'PR 已关闭，未确认必跑检查全部通过。已停止跟踪。' : 'PR closed before all required checks could be verified. Watch stopped.')
    case 'merged': return prefix + (zh ? 'PR 已合并，未确认必跑检查全部通过。已停止跟踪。' : 'PR merged before all required checks could be verified. Watch stopped.')
    case 'none': return prefix + (zh ? '目标分支未设置必跑检查，已停止跟踪。' : 'The target branch has no required checks. Watch stopped.')
  }
}

async function content(job: Job, brief: ProjectBrief, pi: PiService, now: number, signal: AbortSignal) {
  const { plan } = job
  const zh = plan.language === 'zh'
  if (plan.kind === 'reminder') {return `${zh ? '提醒' : 'Reminder'} · ${plan.text}`}
  if (plan.kind === 'digest') {return digest(brief, job.session_id, now, pi.redact, zh, signal)}
  if (plan.kind === 'ci_until_green') {return watch(plan, brief.cwd, pi, now, signal)}
  const label = `CI · ${plan.repo}#${plan.pr}`
  if (now >= plan.expires) {return `${label} · ${zh ? '已停止跟踪，24 小时内未确认结果。' : 'Watch expired without a confirmed result after 24 hours.'}`}
  const status = await pi.followUp.check(brief.cwd, plan.repo, plan.pr, signal)
  if (status === 'pending') {return undefined}
  if (status === 'unavailable') {return `${label} · ${zh ? '无法读取检查，已停止跟踪。请检查沙箱的 gh 登录和仓库权限。' : 'Watch stopped. Check gh authentication and repository access in the sandbox.'}`}
  if (status === 'failed') {return `${label} · ${zh ? '检查失败或取消' : 'Checks failed or cancelled'}`}
  return `${label} · ${zh ? '检查通过' : 'Checks passed'}`
}

export async function deliverNext(store: SessionStore, pi: PiService, now: number, signal = new AbortController().signal) {
  const queue = store.followUps
  const job = queue.claim(now)
  if (!job) {return false}
  const id = job.session_id
  const row = store.ownerOf(id)?.get(id)
  if (!row?.piSessionFile || pi.hosts.get(id)?.busy || signal.aborted) {return true}
  const brief = store.projectBrief(id, row.cwd)
  if (!brief || !brief.privateChat(id)) {return true}
  if (!pi.hosts.get(id) && await pi.trust.question(row.cwd)) {return true}
  if (signal.aborted || !queue.current(job)) {return true}
  const eligible = () => !('repo' in job.plan) || !!queue.context(id)?.admin
  if (!eligible()) {return true}
  const live = await pi.hosts.ensure(id, { cwd: row.cwd, sessionFile: row.piSessionFile, brief, followUps: queue })
  const current = () => !signal.aborted && pi.hosts.get(id) === live && live.sessionFile === row.piSessionFile && !live.busy && queue.current(job) && eligible()
  if (!current()) {return true}
  // A crash may have persisted the note but not its receipt. Don't repeat a GitHub check in that case.
  const recovering = live.hasFollowUp(job.delivery)
  if (!recovering) {
    const note = await queue.read(job, changed => content(job, brief, pi, now, AbortSignal.any([signal, changed])))
    if (!current()) {return true}
    if (!note) {
      const next = now + 120_000
      queue.retry(job, job.plan.kind === 'ci_until_green' ? Math.min(next, job.plan.expires) : next)
      return true
    }
    queue.prepare(job, typeof note === 'string' ? undefined : note.reporting)
    if (!await live.deliverFollowUp(job.delivery, typeof note === 'string' ? note : note.text)) {return true}
  }
  let published = false
  queue.complete(job, now, () => {
    if (recovering && !live.isLatestFollowUp(job.delivery)) {return}
    const outcome = store.ownerOf(id)?.get(id)?.result?.outcome ?? 'reply'
    store.markRun(id, false, { id: job.delivery, outcome })
    published = true
  })
  if (published) {
    if (recovering) {live.resetReaders()}
    live.onActivityChange?.()
  }
  return true
}

export function startFollowUps(store: SessionStore, pi: PiService) {
  const controller = new AbortController()
  const { signal } = controller
  async function drain() {
    while (!signal.aborted && await deliverNext(store, pi, Date.now(), signal)) { /* claim the next due job */ }
  }
  let running: Promise<void> | undefined
  const timer = setInterval(() => {
    running ??= drain().catch(() => {
      process.stderr.write('bangent: follow-up delivery failed; retrying after the lease expires\n')
    }).finally(() => {running = undefined})
  }, 5000)
  timer.unref()
  return async () => {
    clearInterval(timer)
    controller.abort()
    await running
  }
}
