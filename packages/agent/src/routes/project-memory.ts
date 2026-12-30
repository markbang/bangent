import { ApiError } from '@bangent/internal/http'
import type { JsonObject, ProjectMemoryResult, ProjectMemorySource } from '@bangent/protocol'
import { noticeLine } from '../follow-ups/notice'
import { maskMemory } from '../pi/codex-memory'
import type { ProjectMemory } from '../pi/project-memory'
import type { ProjectBrief } from '../projects/project-brief'
import { sessionIdPattern } from './context'

const changed = () => new ApiError(409, 'project-memory-changed', 'Memory changed. Reopen it and check the sources before confirming.')

function safeLine(line: string) {
  return noticeLine(line).replaceAll(/\bsk-[\w-]{12,}/gi, '[redacted]')
}

export function memoryTitle(title: string, redact: (text: string) => string) {
  const safe = safeLine(maskMemory(redact(title)))
  return safe && safe !== 'Untitled' ? safe : undefined
}

export function projectMemoryResult(
  store: ProjectMemory | undefined, project: ProjectBrief, redact: (text: string) => string, binding: string, change?: JsonObject,
): ProjectMemoryResult {
  const { owner, cwd } = project
  const safeText = (text: string) => maskMemory(redact(text)).split('\n').map(safeLine).join('\n')

  function view(snapshot: ReturnType<ProjectMemory['inspect']>): ProjectMemoryResult {
    if (!snapshot) {return { status: 'empty' }}
    const sources = snapshot.sources.map(({ id, at, integrated, excerpt }): ProjectMemorySource => {
      const raw = typeof id === 'string' && sessionIdPattern.test(id) ? project.privateChatTitle(id) : undefined
      if (raw === undefined) {throw changed()}
      return { source: `/s/${id}`, title: memoryTitle(raw, redact), at, integrated, excerpt: safeText(excerpt) }
    })
    const memory = { summary: safeText(snapshot.summary), sources }
    // Consolidation, expiry and a title change need not advance the record counter.
    const revision = new Bun.CryptoHasher('sha256', binding).update(JSON.stringify([owner, cwd, snapshot.revision, memory])).digest('base64url')
    return { status: 'available', memory, revision }
  }

  try {
    if (!store) {throw new Error('Missing memory store.')}
    if (change) {
      const { action, source, confirmed, revision } = change
      const id = typeof source === 'string' && source.startsWith('/s/') ? source.slice(3) : undefined
      if (confirmed !== true || typeof revision !== 'string' || !revision ||
          !(action === 'clear' && Object.keys(change).length === 3 ||
            action === 'forget' && id && sessionIdPattern.test(id) && Object.keys(change).length === 4)) {
        throw new ApiError(400, 'invalid-body', 'Confirm one source or the entire project using the version you reviewed.')
      }
      const result = store.forget(owner, cwd, id, {
        current(snapshot) {
          const latest = view(snapshot)
          return latest.status === 'available' && latest.revision === revision &&
            (action === 'clear' || latest.memory.sources.some(item => item.source === source))
        },
      })
      if (result === undefined) {throw changed()}
    }
    return view(store.inspect(project))
  } catch (error) {
    if (error instanceof ApiError) {throw error}
    throw new ApiError(503, 'unavailable', 'Cannot verify project memory. Reopen it to check the latest state.')
  }
}
