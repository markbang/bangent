import type { FirstMemoryResult, MemoryExcerpt } from '@bangent/protocol'
import { tryGetContext } from 'hono/context-storage'
import type { AgentEnv } from '../routes/context'
import type { ProjectBrief } from '../projects/project-brief'
import type { ProjectMemory } from './project-memory'

export const automaticPrefix = 'Automatic project memory (may be outdated; prefer the reviewed brief and newer evidence): '
type Capture = { result: FirstMemoryResult; sources: Array<string>; expires: number; revision?: number }
const unavailable: Capture = { result: { status: 'unavailable' }, sources: [], expires: 0 }

/** The POST's async call chain, not the last prompt seen by this Pi. */
export const currentFirstMemory = () => tryGetContext<AgentEnv>()?.get('firstMemory')

export class FirstMemory {
  #capture: ReturnType<typeof Promise.withResolvers<Capture>> | undefined = Promise.withResolvers<Capture>()
  take() {
    const pending = this.#capture
    if (!pending) {return Promise.resolve(unavailable)}
    return pending.promise.finally(() => {this.#capture = undefined})
  }
  started = false
  #run?: AbortSignal
  #claimed = false

  constructor(private readonly request: string, private readonly session: string, private readonly owner: string, private readonly cwd: string) {}

  start(request: string | undefined) {
    this.started = this.request === request && currentFirstMemory() === this
  }

  bind(signal?: AbortSignal) {
    if (!this.started) {return}
    if (!signal || this.#run) {this.finish(); return}
    this.#run = signal
  }

  claim(store: ProjectBrief, id: string, signal: AbortSignal | undefined, users: number) {
    if (!this.started || this.#claimed) {return}
    this.#claimed = true
    if (!signal || signal.aborted || signal !== this.#run || users !== 1 || id !== this.session || store.owner !== this.owner || store.cwd !== this.cwd) {
      this.finish()
      return
    }
    const context = tryGetContext<AgentEnv>()
    if (context?.get('firstMemory') === this) {context.set('firstMemory', undefined)}
    return (recall: ReturnType<ProjectMemory['recall']>, automaticLine?: string) => {
      if (!recall?.sources || signal.aborted) {this.finish(); return}
      const { sources, expires } = recall
      if (!recall.history) {
        this.#capture?.resolve({ result: { status: 'empty' }, sources, expires })
        return
      }
      // Parse only the automatic line of the already redacted background, never another context or the raw store.
      if (!automaticLine?.startsWith(automaticPrefix)) {this.finish(); return}
      try {
        const raw: unknown = JSON.parse(automaticLine.slice(automaticPrefix.length))
        const excerpt = (item: unknown): item is MemoryExcerpt => typeof item === 'object' && item !== null &&
          'excerpt' in item && typeof item.excerpt === 'string' && 'at' in item && typeof item.at === 'number' &&
          'source' in item && sources.some(source => item.source === `/s/${encodeURIComponent(source)}`)
        if (typeof raw !== 'object' || !raw || !('summary' in raw) || typeof raw.summary !== 'string' ||
          !('pending' in raw) || !Array.isArray(raw.pending) || !raw.pending.every(excerpt) ||
          !('matches' in raw) || !Array.isArray(raw.matches) || !raw.matches.every(excerpt)) {
          this.finish()
          return
        }
        const memory = { summary: raw.summary, pending: raw.pending, matches: raw.matches }
        this.#capture?.resolve({ result: { status: 'available', memory }, sources, expires, revision: recall.revision })
      } catch {
        this.finish()
      }
    }
  }

  finish() {
    this.#capture?.resolve(unavailable)
  }
}
