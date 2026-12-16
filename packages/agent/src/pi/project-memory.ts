import { existsSync } from 'node:fs'
import type { ExtensionContext } from '@earendil-works/pi-coding-agent'
import { CodexMemory, memoryScope } from './codex-memory'
import type { ProjectBrief } from '../projects/project-brief'

type Job = { scope: string; controller: AbortController }

/** One idle timer per chat, one background model request at a time across the service. */
export class ProjectMemory {
  readonly #jobs = new Map<string, Job>()
  readonly #visibility = new Map<string, AbortController>()
  #queue = Promise.resolve()
  #engine?: CodexMemory
  #closed = false

  constructor(private readonly root: string, private readonly idleMs: number, private readonly log: (message: string) => void) {}

  get engine() {return this.#engine ??= new CodexMemory(this.root)}

  visibility(owner: string, cwd: string) {
    const scope = memoryScope(owner, cwd)
    let lifetime = this.#visibility.get(scope)
    if (!lifetime) {
      lifetime = new AbortController()
      this.#visibility.set(scope, lifetime)
    }
    return lifetime.signal
  }

  recall(project: ProjectBrief, id: string, question: string, includeSources: boolean) {
    if (!this.idleMs || this.#closed || !project.privateChat(id) || !existsSync(this.root)) {return}
    try {
      return this.engine.recall(memoryScope(project.owner, project.cwd), question, includeSources)
    } catch {
      this.log('Project memory unavailable; check the agent data directory and memory database.')
    }
  }

  schedule(project: ProjectBrief, id: string, ctx: ExtensionContext, conversation: (since: string | undefined, createdAt: number) => string, redact: (text: string) => string) {
    if (!this.idleMs || this.#closed) {return}
    const createdAt = project.privateChatCreatedAt(id)
    if (createdAt === undefined) {return}
    this.cancel(id)
    const scope = memoryScope(project.owner, project.cwd)
    const controller = new AbortController()
    const { signal } = controller
    this.#jobs.set(id, { scope, controller })
    const valid = () => !signal.aborted && project.privateChat(id) && ctx.isIdle()
    const timer = setTimeout(() => {
      this.#queue = this.#queue.then(async () => {
        if (valid()) {await this.engine.remember(scope, ctx, id, since => conversation(since, createdAt), signal, valid, redact)}
      }).catch(() => {
        if (!signal.aborted) {this.log('Project memory update failed; check model availability, quota and storage.')}
      }).finally(() => {
        if (!signal.aborted) {this.#jobs.delete(id)}
      })
    }, this.idleMs)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  }

  cancel(id: string) {
    this.#jobs.get(id)?.controller.abort()
    this.#jobs.delete(id)
  }

  forget(owner: string, cwd: string, sessionId?: string) {
    const scope = memoryScope(owner, cwd)
    this.#visibility.get(scope)?.abort()
    this.#visibility.delete(scope)
    for (const [id, job] of this.#jobs) {
      if (job.scope === scope && (!sessionId || sessionId === id)) {this.cancel(id)}
    }
    // Deletion still applies while generation and recall are switched off.
    if (existsSync(this.root)) {this.engine.forget(scope, sessionId)}
  }

  async close() {
    this.#closed = true
    for (const lifetime of this.#visibility.values()) {lifetime.abort()}
    this.#visibility.clear()
    for (const id of this.#jobs.keys()) {this.cancel(id)}
    await this.#queue
    this.#engine?.close()
  }
}
