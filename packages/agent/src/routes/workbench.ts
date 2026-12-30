import { ApiError } from '@bangent/internal/http'
import type { Workbench } from '@bangent/protocol'
import { noticeLine } from '../follow-ups/notice'
import { receipts } from '../follow-ups/receipts'
import { control, visible } from '../follow-ups/store'
import { maskMemory } from '../pi/codex-memory'
import { ProjectError } from '../projects/projects'
import type { OwnerSessions } from '../sessions/session-store'
import type { RouteDeps, SessionAccess } from './context'

export function workbench(query: URLSearchParams, owner: OwnerSessions, { pi, sessions }: RouteDeps, { activity }: SessionAccess): Workbench {
  const project = query.get('project')
  if (query.size !== (project === null ? 0 : 1)) {throw new ApiError(400, 'invalid-query', 'Expected a single project or no query.')}
  const { projects, hosts } = pi
  const scopes = new Map<string, string>()
  let selected: string | undefined
  if (project !== null) {
    try {
      selected = projects.resolve(project).path
    } catch (error) {
      if (error instanceof ProjectError) {throw new ApiError(400, 'invalid-project', 'Choose a current project.')}
      throw error
    }
    activity.assertAvailable(selected)
    scopes.set(selected, project)
  } else {
    for (const { path, id } of projects.list()) {scopes.set(path, id)}
    if (!scopes.size) {scopes.set(projects.root, '.')}
  }

  let redact: typeof pi.redact | undefined
  function line(raw: string) {
    redact ??= pi.redactor()
    const masked = maskMemory(redact(raw)).replaceAll(/\bsk-[\w-]{12,}|(?:token|password|secret|api[ _-]?key|authorization|密码|密钥|令牌)["']?\s*[:：=].*/gis, '[redacted]')
    const chars = Array.from(noticeLine(masked).replaceAll(/\s+/g, ' '))
    return chars.length > 200 ? `${chars.slice(0, 199).join('')}…` : chars.join('')
  }

  const result: Workbench = { waiting: [], followUps: [] }
  for (const { sessionId, title, cwd } of owner.waitingChats(hosts.waiting, selected)) {
    const scope = scopes.get(cwd)
    const dialog = hosts.get(sessionId)?.view.dialogs[0]
    if (!scope || !dialog) {continue}
    // Details, options and editor contents stay in the chat the owner chooses to open.
    result.waiting.push({ sessionId, title: line(title), project: scope, method: dialog.method, question: line(dialog.title) })
  }

  const now = Date.now()
  const checks = new Map<string, ReturnType<typeof receipts>>()
  for (const { title, cwd, job, file } of sessions.followUps.ongoing(owner.userId, selected)) {
    const scope = scopes.get(cwd)
    const item = control(job)
    if (!scope || !item || (item.kind === 'ci_until_green' && item.expires <= now)) {continue}
    const sessionId = job.session_id
    let delivered = checks.get(sessionId)
    if (!delivered) {
      delivered = receipts(file ?? undefined, hosts.get(sessionId))
      checks.set(sessionId, delivered)
    }
    if (!visible(job, delivered)) {continue}
    if (item.kind === 'ci_until_green') {item.repo = line(item.repo)}
    result.followUps.push({ ...item, sessionId, title: line(title), project: scope, actions: [item.paused ? 'resume' : 'pause', 'cancel'] })
  }
  return result
}
