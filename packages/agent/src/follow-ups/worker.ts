import { recentReplies } from '../pi/recent-reply'
import type { ProjectBrief } from '../projects/project-brief'
import type { PiService } from '../service'
import type { SessionStore } from '../sessions/session-store'
import type { Job } from './store'

async function digest(brief: ProjectBrief, id: string, now: number, redact: (text: string) => string, zh: boolean) {
  const chats = brief.recentChats(id)
  const replies = await Promise.all(chats.map(chat => recentReplies(chat.file, redact)))
  const visible = new Set(brief.recentChats(id).map(chat => chat.file))
  const excerpts = replies.flatMap(([reply], index) => {
    if (!reply || !visible.has(chats[index].file) || reply.at < now - 86_400_000) {return []}
    const text = reply.text.replaceAll(/\s+/g, ' ')
    return [`• ${text.length > 240 ? `${text.slice(0, 239)}…` : text}`]
  })
  if (!excerpts.length) {return zh ? '项目日报 · 过去 24 小时没有其他近期对话的新回复。' : 'Project digest · No new replies in other recent chats in the last 24 hours.'}
  return [zh ? '项目日报 · 最近 24 小时的回复摘录' : 'Project digest · Reply excerpts from the last 24 hours', ...excerpts].join('\n')
}

async function content(job: Job, brief: ProjectBrief, pi: PiService, now: number, signal: AbortSignal) {
  const { plan } = job
  const zh = plan.language === 'zh'
  if (plan.kind === 'reminder') {return `${zh ? '提醒' : 'Reminder'} · ${plan.text}`}
  if (plan.kind === 'digest') {return digest(brief, job.session_id, now, pi.followUp.redact, zh)}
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
  if (job.plan.kind === 'ci' && !queue.context(id)?.admin) {return true}
  const live = await pi.hosts.ensure(id, { cwd: row.cwd, sessionFile: row.piSessionFile, brief, followUps: queue })
  const current = () => !signal.aborted && pi.hosts.get(id) === live && live.sessionFile === row.piSessionFile && !live.busy && queue.current(job)
  if (!current()) {return true}
  // A crash may have persisted the note but not its receipt. Don't repeat a GitHub check in that case.
  if (!live.hasFollowUp(job.delivery)) {
    const text = await content(job, brief, pi, now, signal)
    if (!current()) {return true}
    if (!text) {
      queue.retry(job, now + 120_000)
      return true
    }
    if (!await live.deliverFollowUp(job.delivery, text)) {return true}
  }
  queue.complete(job, now, () => {
    const outcome = store.ownerOf(id)?.get(id)?.result?.outcome ?? 'reply'
    store.markRun(id, false, { id: job.delivery, outcome })
  })
  live.onActivityChange?.()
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
