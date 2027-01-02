import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { decode, validCommandEnvironment } from '../../relay/src/wire'
import type { Entry, Launch, Operation } from '../../relay/src/wire'
import { hash, savePrivate } from './config'
import type { ExecutorMode } from './config'
import type { Mount, Storage } from './storage'
import { checkout, publish, parts } from './workspace'
import type { Exchange } from './workspace'

export const detach = Symbol('detach')

export type Task = { slot?: number; name: string; root: string; mounts: Array<Mount>; gpu: boolean; environment?: Record<string, string> }
export interface Executor {
  readonly mode: ExecutorMode
  start(task: Task): Promise<void>
  follow(name: string, output: (text: string) => Promise<void>, signal: AbortSignal): Promise<number>
  discard(name: string): Promise<void>
}

type Journal = { name: string; executor?: ExecutorMode; jobId: string; project: string; storage: Array<string>; files: Array<Entry> }
type Reason = Extract<Operation, { type: 'fail' }>['reason']
function isJournal(value: unknown): value is Journal {
  return !!value && typeof value === 'object' && 'name' in value && typeof value.name === 'string'
    && /^bangent-[a-f0-9-]{36}$/.test(value.name) && 'jobId' in value && typeof value.jobId === 'string'
    && 'project' in value && typeof value.project === 'string' && 'storage' in value && Array.isArray(value.storage)
    && 'files' in value && Array.isArray(value.files)
}

export function journalName(slot: number): string { return slot === 0 ? 'active.json' : `active-${slot}.json` }

export class Runner {
  readonly #journal: string
  monitored?: { jobId: string; name: string; dir: string }
  constructor(private readonly home: string, private readonly executor: Executor, readonly storage: Storage, private readonly slot = 0) {
    this.#journal = join(home, journalName(slot))
  }

  forSlot(slot: number): Runner { return new Runner(this.home, this.executor, this.storage, slot) }

  async savedSlots(): Promise<Array<number>> {
    const slots: Array<number> = []
    for (const file of await readdir(this.home)) {
      const match = /^active(?:-([1-9]\d*))?\.json$/.exec(file)
      if (!match) { continue }
      const slot = Number(match[1] ?? 0)
      if (Number.isSafeInteger(slot)) { slots.push(slot) }
    }
    return slots
  }

  async #previous(): Promise<Journal | undefined> {
    if (!await Bun.file(this.#journal).exists()) { return }
    const value: unknown = JSON.parse(await readFile(this.#journal, 'utf8'))
    if (!isJournal(value) || (value.executor ?? 'docker') !== this.executor.mode) { throw new Error('Invalid active job receipt') }
    return value
  }
  async clean(): Promise<void> {
    const prior = await this.#previous()
    if (prior) {
      await this.executor.discard(prior.name)
      await rm(join(this.home, 'projects', hash(prior.project), 'job.sh'), { force: true })
      await rm(join(this.home, 'projects', hash(prior.project), 'pi-home'), { recursive: true, force: true })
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
        name: `bangent-${crypto.randomUUID()}`, executor: this.executor.mode, jobId, project: fresh.project, files: fresh.files, storage: fresh.storage,
      } : previous
      if (!task || task.jobId !== jobId) { throw new Error('Missing receipt') }
      const root = join(this.home, 'projects', hash(task.project))
      if (fresh) {
        reason = 'sandbox'
        if (fresh.environment !== undefined && !validCommandEnvironment(fresh.environment)) { throw new Error('Invalid command environment') }
        reason = 'files'
        await mkdir(join(root, 'cache'), { recursive: true })
        await checkout(root, task.files, exchange, fresh.batch)
        // Never overlay the device user's home. This disposable input is outside the published checkout.
        const piHome = join(root, 'pi-home')
        await rm(piHome, { recursive: true, force: true })
        await mkdir(piHome, { mode: 0o700 })
        let remaining = 1024 * 1024
        if ((fresh.piHome?.length ?? 0) > 256) { throw new Error('Too many Home files') }
        for (const item of fresh.piHome ?? []) {
          const file = join(piHome, ...parts(item.path))
          const bytes = decode(item.data)
          remaining -= bytes.length + item.path.length
          if (remaining < 0) { throw new Error('Home too large') }
          await mkdir(dirname(file), { recursive: true })
          await writeFile(file, bytes, { flag: 'wx', mode: item.executable ? 0o500 : 0o400 })
        }
        reason = 'storage'
        const mounts = await this.storage.mounts(task.project, task.storage, root)
        reason = 'sandbox'
        await savePrivate(this.#journal, task)
        await writeFile(join(root, 'job.sh'), fresh.command, { flag: 'wx', mode: 0o600 })
        signal.throwIfAborted()
        await this.executor.start({ slot: this.slot, name: task.name, root, mounts, gpu: fresh.gpu, environment: fresh.environment })
      } else {
        // The job is independent of this client. Replay its retained output, never its command.
        await exchange({ type: 'output', text: '', reset: true })
      }
      this.monitored = { jobId, name: task.name, dir: join(this.home, task.name) }
      const exitCode = await this.executor.follow(task.name, async (text) => { await exchange({ type: 'output', text }) }, signal)
      this.monitored = undefined
      await this.clean()
      signal.throwIfAborted()
      reason = 'files'
      const diff = await publish(root, task.files, exchange, fresh?.batch)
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
