import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Entry, Launch, Operation } from '../../relay/src/wire'
import { hash, savePrivate } from './config'
import type { Sandbox } from './docker'
import type { Storage } from './storage'
import { checkout, publish } from './workspace'
import type { Exchange } from './workspace'

export const detach = Symbol('detach')

type Journal = { name: string; jobId: string; project: string; storage: Array<string>; files: Array<Entry> }
type Reason = Extract<Operation, { type: 'fail' }>['reason']
function isJournal(value: unknown): value is Journal {
  return !!value && typeof value === 'object' && 'name' in value && typeof value.name === 'string'
    && /^bangent-[a-f0-9-]{36}$/.test(value.name) && 'jobId' in value && typeof value.jobId === 'string'
    && 'project' in value && typeof value.project === 'string' && 'storage' in value && Array.isArray(value.storage)
    && 'files' in value && Array.isArray(value.files)
}

export class Runner {
  readonly #journal: string
  constructor(private readonly home: string, private readonly sandbox: Sandbox, readonly storage: Storage) {
    this.#journal = join(home, 'active.json')
  }

  async #previous(): Promise<Journal | undefined> {
    if (!await Bun.file(this.#journal).exists()) { return }
    const value: unknown = JSON.parse(await readFile(this.#journal, 'utf8'))
    if (!isJournal(value)) { throw new Error('Invalid active job receipt') }
    return value
  }
  async clean(): Promise<void> {
    const prior = await this.#previous()
    if (prior) {
      await this.sandbox.discard(prior.name)
      await rm(join(this.home, 'projects', hash(prior.project), 'job.sh'), { force: true })
      await rm(this.#journal, { force: true })
    }
  }

  async execute(jobId: string, launch: Launch | undefined, exchange: Exchange, signal: AbortSignal): Promise<void> {
    let reason: Reason = 'lost'
    try {
      const previous = await this.#previous()
      if (previous && previous.jobId !== jobId) { await this.clean() }
      if (signal.aborted) { throw new Error('Stopped') }
      const fresh = previous?.jobId === jobId ? undefined : launch
      const task = fresh ? {
        name: `bangent-${crypto.randomUUID()}`, jobId, project: fresh.project, files: fresh.files, storage: fresh.storage,
      } : previous
      if (!task || task.jobId !== jobId) { throw new Error('Missing receipt') }
      const root = join(this.home, 'projects', hash(task.project))
      if (fresh) {
        reason = 'files'
        await mkdir(join(root, 'cache'), { recursive: true })
        await checkout(root, task.files, exchange)
        reason = 'storage'
        const mounts = await this.storage.mounts(task.project, task.storage, root)
        reason = 'sandbox'
        await savePrivate(this.#journal, task)
        await writeFile(join(root, 'job.sh'), fresh.command, { flag: 'wx', mode: 0o600 })
        signal.throwIfAborted()
        await this.sandbox.start({ name: task.name, root, mounts, gpu: fresh.gpu })
      } else {
        // Re-read the independent container log from the beginning; never replay the command.
        await exchange({ type: 'output', text: '', reset: true })
      }
      const exitCode = await this.sandbox.follow(task.name, async (text) => { await exchange({ type: 'output', text }) }, signal)
      await this.clean()
      signal.throwIfAborted()
      reason = 'files'
      const diff = await publish(root, task.files, exchange)
      signal.throwIfAborted()
      reason = 'storage'
      await this.storage.save(task.project, task.storage, root)
      signal.throwIfAborted()
      await exchange({ type: 'finish', ...diff, exitCode })
    } catch {
      if (signal.reason === detach) { return }
      if (signal.aborted) { reason = 'stopped' }
      try { await this.clean() } catch { reason = 'sandbox' }
      await exchange({ type: 'fail', reason }).catch(() => {})
    }
  }
}
