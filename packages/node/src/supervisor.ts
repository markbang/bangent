import { mkdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validCommandEnvironment } from '../../relay/src/wire'
import { credentials, hash, savePrivate } from './config'
import type { ExecutorMode } from './config'
import { redact } from './redact'
import { journalName } from './runner'
import type { Executor, Task } from './runner'

const tailSize = 65_536
const leaseMs = 120_000
const heartbeatMs = 10_000

type Status = { at: number; length: number; tail: string; exit?: number | null }

async function status(dir: string): Promise<Status> {
  const value: unknown = JSON.parse(await readFile(join(dir, 'status.json'), 'utf8'))
  const exit = value && typeof value === 'object' && 'exit' in value ? value.exit : undefined
  if (!value || typeof value !== 'object' || !('at' in value) || typeof value.at !== 'number'
    || !('length' in value) || typeof value.length !== 'number' || !('tail' in value) || typeof value.tail !== 'string'
    || (exit !== undefined && exit !== null && typeof exit !== 'number')) { throw new Error('Invalid job state') }
  return { at: value.at, length: value.length, tail: value.tail, exit }
}

async function capture(stream: ReadableStream<Uint8Array>, current: Status, values: Array<string>): Promise<void> {
  for await (const text of redact(stream, values)) {
    current.length += text.length
    current.tail = (current.tail + text).slice(-tailSize)
  }
}

export abstract class Supervisor implements Executor {
  abstract readonly mode: ExecutorMode
  constructor(private readonly home: string) {}

  protected exists(name: string): Promise<boolean> { return Bun.file(join(this.home, name, 'status.json')).exists() }

  async start({ slot = 0, name, mounts, environment = {} }: Task): Promise<void> {
    const dir = join(this.home, name)
    await mkdir(dir, { mode: 0o700 })
    if (this.mode === 'host') {
      await mkdir(join(dir, 'mounts'))
      for (const { id, source } of mounts) { await symlink(source, join(dir, 'mounts', id)) }
    }
    await savePrivate(join(dir, 'status.json'), { at: Date.now(), length: 0, tail: '' })
    await writeFile(join(dir, 'lease'), '', { flag: 'wx' })
    const entry = Bun.env.BANGENT_NODE_AOT ? ['--aot-program-file', Bun.env.BANGENT_NODE_AOT] : Bun.main.startsWith('/$bunfs/') ? [] : ['--no-install', '--no-env-file', '--config=/dev/null', Bun.main]
    const { HOME, USER, LOGNAME, LANG, LC_ALL, PATH, TMPDIR, SHELL } = Bun.env
    const { DOCKER_HOST, DOCKER_CONTEXT, DOCKER_CONFIG, DOCKER_TLS, DOCKER_TLS_VERIFY, DOCKER_CERT_PATH, XDG_RUNTIME_DIR } = Bun.env
    const docker = this.mode === 'docker' ? { DOCKER_HOST, DOCKER_CONTEXT, DOCKER_CONFIG, DOCKER_TLS, DOCKER_TLS_VERIFY, DOCKER_CERT_PATH, XDG_RUNTIME_DIR } : {}
    const worker = Bun.spawn([process.execPath, ...entry, '--supervise', name], {
      cwd: this.home, detached: true, stdio: ['pipe', 'ignore', 'ignore'],
      env: { HOME, USER, LOGNAME, LANG, LC_ALL, PATH, TMPDIR, SHELL, BANGENT_NODE_HOME: this.home, BANGENT_NODE_SLOT: String(slot), ...docker },
    })
    try {
      await worker.stdin.write(JSON.stringify(environment))
      await worker.stdin.end()
    } finally { worker.unref() }
  }

  async follow(name: string, output: (text: string) => Promise<void>, signal: AbortSignal): Promise<number> {
    const dir = join(this.home, name)
    let length = 0
    let nextOutput = 0
    let renewed = 0
    for (;;) {
      signal.throwIfAborted()
      const current = await status(dir)
      const delta = current.length - length
      // Flush the first and final chunks immediately; coalesce noisy progress.
      if (delta > 0 && (current.exit !== undefined || Date.now() >= nextOutput)) {
        if (delta > current.tail.length) { await output('[earlier output omitted]\n') }
        await output(current.tail.slice(-delta))
        length = current.length
        nextOutput = Date.now() + 1000
      }
      if (typeof current.exit === 'number') { return current.exit }
      if (current.exit === null || Date.now() - current.at > heartbeatMs) { throw new Error('Job interrupted') }
      if (Date.now() - renewed > 5000) {
        const now = new Date()
        await utimes(join(dir, 'lease'), now, now)
        renewed = now.getTime()
      }
      await Bun.sleep(100)
    }
  }

  async discard(name: string): Promise<void> {
    const dir = join(this.home, name)
    await rm(join(dir, 'lease'), { force: true })
    if (await this.exists(name)) {
      const deadline = Date.now() + heartbeatMs
      for (;;) {
        const current = await status(dir)
        if (current.exit !== undefined || Date.now() - current.at > heartbeatMs) { break }
        if (Date.now() > deadline) { throw new Error('Job did not stop') }
        await Bun.sleep(50)
      }
    }
    await rm(dir, { recursive: true, force: true })
  }
}

export type JobContext = { name: string; dir: string; root: string; environment: Record<string, string> }
type Start = (job: JobContext) => {
  child: Bun.Subprocess<'ignore' | Uint8Array, 'pipe', 'ignore'>
  stop: (completed: boolean) => void | Promise<void>
}

// Only this supervisor owns the child. Reconnecting clients never signal a saved PID.
export async function supervise(home: string, name: string, start: Record<ExecutorMode, Start>): Promise<void> {
  const { executor } = await credentials(home)
  if (!/^bangent-[a-f0-9-]{36}$/.test(name)) { throw new Error('Invalid job') }
  const job: unknown = JSON.parse(await readFile(join(home, journalName(Number(Bun.env.BANGENT_NODE_SLOT ?? 0))), 'utf8'))
  if (!job || typeof job !== 'object' || !('name' in job) || job.name !== name || !('executor' in job) || job.executor !== executor
    || !('project' in job) || typeof job.project !== 'string') { throw new Error('No matching job') }
  const dir = join(home, name)
  await writeFile(join(dir, 'started'), '', { flag: 'wx' })
  const file = join(dir, 'status.json')
  const leased = async () => Date.now() - (await stat(join(dir, 'lease'))).mtimeMs < leaseMs
  const current: Status = { at: Date.now(), length: 0, tail: '' }
  const root = join(home, 'projects', hash(job.project))
  try {
    const environment: unknown = JSON.parse(await Bun.stdin.text())
    if (!validCommandEnvironment(environment) || !await leased()) { return }
    const { child, stop } = start[executor]({ dir, root, name, environment })
    if (executor === 'host') { await writeFile(join(dir, 'pgid'), String(child.pid), { flag: 'wx' }).catch(() => {}) }
    let lostOutput = false
    const drained = capture(child.stdout, current, Object.values(environment)).catch(() => { lostOutput = true })
    let completed = false
    try {
      let written = 0
      while (!lostOutput && await leased()) {
        if (child.exitCode !== null || child.signalCode !== null) { completed = true; break }
        if (written !== current.length || Date.now() - current.at > 2000) {
          written = current.length
          current.at = Date.now()
          await savePrivate(file, current)
        }
        await Bun.sleep(100)
      }
    } finally {
      await stop(completed)
      await drained
      const exit = await child.exited
      if (completed && !lostOutput) { current.exit = exit }
    }
  } finally {
    await savePrivate(file, { ...current, exit: current.exit ?? null })
  }
}
