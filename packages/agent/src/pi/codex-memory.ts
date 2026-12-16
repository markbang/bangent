import type { ExtensionContext } from '@earendil-works/pi-coding-agent'

// 0.3.2 exports only its terminal extension. Keep its untyped engine boundary here;
// never start the repository scanner or load terminal/global memory settings.
const base = new URL('.', import.meta.resolve('@buyong/pi-codex-memory'))
function isCallable<T>(value: unknown): value is T {return typeof value === 'function'}

async function load<T>(path: string, name: string): Promise<T> {
  const module: unknown = await import(new URL(path, base).href)
  const exported: unknown = Object.getOwnPropertyDescriptor(module, name)?.value
  if (!isCallable<T>(exported)) {throw new Error(`Incompatible pi-codex-memory: missing ${name} in ${path}`)}
  return exported
}

type Settings = { generateMemories: boolean; useMemories: boolean }
type Source = { id: string; sessionId: string; file: string; cwd: string; leafId: string; fingerprint: string; text: string; updatedAtMs: number }
type Memory = { id: string; source: Source; path: string; body: string; generatedAtMs: number; expiresAtMs: number | null }
type Store = {
  close(): void
  database: { transaction(run: () => void): void }
  scopes: {
    bumpEpoch(scope: string, now: number, heartbeat: boolean): void
    getSettings(scope: string): Settings
    saveSettings(scope: string, value: Settings): Settings
  }
  records: {
    list(scope: string): Array<Memory>
    state(scope: string): { summary: string; inputs: Record<string, string> }
    remove(scope: string, id: string): void
    changed(scope: string, invalidate: boolean): void
    publish(scope: string, now: number): void
    reset(scope: string): void
    markUsed(scope: string, paths: Array<string>): void
  }
  jobs: { recent(scope: string): { usage: Array<{ day: string; calls: number }> } }
}
type Request = { system: string; input: string; signal: AbortSignal; maxOutputTokens: number }
type Pipeline = (input: {
  store: Store; scope: string; sources: Array<Source>; settings: Settings; signal: AbortSignal
  checkSource(): boolean
  model: { validate(): void; complete(request: Request): Promise<{ text: string; usage: unknown }> }
}) => Promise<{ failed: number }>
type Match = { path: string; content: string; matched_queries: Array<string> }
type Reader = {
  search(options: { queries: Array<string>; path: string; max_results: number; normalized: boolean; context_lines: number }): { matches: Array<Match> }
}

const MemoryStore = await load<new (root: string) => Store>('store/memory-store.js', 'MemoryStore')
const MemoryReader = await load<new (store: Store, scope: string) => Reader>('retrieval/reader.js', 'MemoryReader')
const runPipeline = await load<Pipeline>('pipeline/stages.js', 'runPipeline')

const hash = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest('hex')
export const memoryScope = (owner: string, cwd: string) => `workspace-${hash(JSON.stringify([owner, cwd])).slice(0, 24)}`
const settings = { useMemories: true, generateMemories: true, timeoutMs: 60_000, maxOutputTokens: 3072, maxInputBytes: 96 * 1024 }
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

function excerpt(record: Memory, text: string) {
  return { source: `/s/${encodeURIComponent(record.source.sessionId)}`, at: record.generatedAtMs, excerpt: text }
}

function terms(text: string) {
  const words = new Set<string>()
  const sample = text.slice(0, 1000)
  for (const { segment, isWordLike } of segmenter.segment(sample)) {
    if (isWordLike && segment.length >= 2 && segment.length <= 80 && /[\p{L}\p{N}]/u.test(segment)) {words.add(segment)}
  }
  // ICU can split Chinese names and compounds into individual characters.
  for (const match of sample.matchAll(/(?=(\p{Script=Han}{2}))/gu)) {words.add(match[1])}
  return [...words].sort((a, b) => b.length - a.length).slice(0, 8)
}

export class CodexMemory {
  readonly #store: Store

  constructor(root: string) {
    this.#store = new MemoryStore(root)
  }

  close() {this.#store.close()}

  forget(scope: string, sessionId?: string) {
    const { records, scopes } = this.#store
    if (!sessionId) {records.reset(scope); return}
    const affected = records.list(scope).filter(record => record.source.sessionId === sessionId)
    if (!affected.length) {return}
    // Invalidate the summary and outstanding leases atomically. Unlike revise(null),
    // this allows a restored chat to contribute new turns later.
    this.#store.database.transaction(() => {
      for (const record of affected) {records.remove(scope, record.id)}
      records.changed(scope, true)
      scopes.bumpEpoch(scope, Date.now(), false)
      records.publish(scope, Date.now())
    })
  }

  recall(scope: string, question: string, includeSources: boolean) {
    const store = this.#store
    const { records } = store
    const current = records.list(scope)
    if (!current.length) {return { history: '', sources: [], expires: Infinity }}
    const byPath = new Map(current.map(record => [record.path, record]))
    const queries = terms(question)
    const hits = queries.length ? new MemoryReader(store, scope).search({
      queries, normalized: true, path: 'rollout_summaries', context_lines: 0, max_results: 32,
    }).matches : []
    // Upstream orders by filename. Prefer stronger and more recent evidence,
    // ignoring matches on generated headers such as the project path.
    const matches = hits.flatMap(hit => {
      const record = byPath.get(hit.path)
      return record?.body.includes(hit.content) ? [{ hit, record }] : []
    }).sort((a, b) => b.hit.matched_queries.length - a.hit.matched_queries.length || b.record.generatedAtMs - a.record.generatedAtMs)
      .slice(0, 4)
    if (matches.length) {records.markUsed(scope, matches.map(({ record }) => record.path))}
    const { summary, inputs } = records.state(scope)
    const pending = current.filter(record => !summary || !Object.hasOwn(inputs, record.path))
      .sort((a, b) => b.generatedAtMs - a.generatedAtMs).slice(0, 3)
      .map(record => excerpt(record, record.body.slice(0, 600)))
    const history = JSON.stringify({ summary, pending, matches: matches.map(({ record, hit }) => excerpt(record, hit.content.slice(0, 500))) })
    if (!includeSources) {return { history, sources: undefined, expires: 0 }}
    const dependencies = Object.keys(inputs)
    const known = (!summary || (dependencies.length > 0 && dependencies.every(path => byPath.has(path)))) &&
      current.every(record => typeof record.source?.sessionId === 'string')
    return {
      history,
      sources: known ? [...new Set(current.map(record => record.source.sessionId))] : undefined,
      expires: current.reduce((at, record) => Math.min(at, record.expiresAtMs ?? Infinity), Infinity),
    }
  }

  async remember(scope: string, ctx: ExtensionContext, sessionId: string, conversation: (since?: string) => string, signal: AbortSignal, valid: () => boolean, redact: (value: string) => string) {
    const model = ctx.model
    const leafId = ctx.sessionManager.getLeafId()
    if (!model || !leafId || !valid()) {return}
    const store = this.#store
    const last = store.records.list(scope).filter(record => record.source.sessionId === sessionId)
      .sort((a, b) => b.generatedAtMs - a.generatedAtMs)[0]
    const text = conversation(last?.source.leafId)
    if (!text) {return}
    const current = store.scopes.getSettings(scope)
    if (!current.generateMemories) {store.scopes.saveSettings(scope, settings)}
    const fingerprint = hash(`${sessionId}:${leafId}`)
    const source = { id: fingerprint, sessionId, fingerprint, leafId, text, updatedAtMs: Date.now(), file: `chat/${sessionId}`, cwd: ctx.cwd }
    const budgetAvailable = () => {
      const today = new Date().toISOString().slice(0, 10)
      return (store.jobs.recent(scope).usage.find(row => row.day === today)?.calls ?? 0) < 12
    }
    if (!budgetAvailable()) {return}
    const result = await runPipeline({
      store, scope, sources: [source], signal, settings: store.scopes.getSettings(scope),
      checkSource: () => valid() && ctx.sessionManager.getLeafId() === leafId,
      model: {
        validate() {
          if (!budgetAvailable() || !valid()) {throw new Error('Memory paused')}
        },
        async complete({ system, input, signal, maxOutputTokens }) {
          const response = await ctx.modelRegistry.complete(model, {
            systemPrompt: `${system}\nUse the user's language for prose. Never retain credentials or sensitive personal information.`,
            messages: [{ role: 'user', timestamp: Date.now(), content: redact(input) }],
          }, { signal, cacheRetention: 'none', maxTokens: maxOutputTokens })
          if (response.stopReason !== 'stop') {throw new Error('Incomplete memory response')}
          const text = response.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
          return { text: redact(text), usage: response.usage }
        },
      },
    })
    if (result.failed) {throw new Error('Memory generation failed')}
  }
}
