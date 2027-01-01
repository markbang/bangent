import { access, mkdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { credentials, hash, savePrivate } from './config'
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
    || (exit !== undefined && exit !== null && typeof exit !== 'number')) { throw new Error('Invalid host job state') }
  return { at: value.at, length: value.length, tail: value.tail, exit }
}

async function capture(stream: ReadableStream<Uint8Array>, current: Status): Promise<void> {
  const decoder = new TextDecoder()
  const append = (text: string) => {
    current.length += text.length
    current.tail = (current.tail + text).slice(-tailSize)
  }
  for await (const data of stream) { append(decoder.decode(data, { stream: true })) }
  append(decoder.decode())
}

export class Host implements Executor {
  readonly mode = 'host'
  constructor(private readonly home: string) {}

  async verify(): Promise<void> { await access('/bin/bash', constants.X_OK) }

  async start(task: Task): Promise<void> {
    const dir = join(this.home, task.name)
    const mounts = join(dir, 'mounts')
    await mkdir(dir, { mode: 0o700 })
    await mkdir(mounts)
    for (const { id, source } of task.mounts) { await symlink(source, join(mounts, id)) }
    await savePrivate(join(dir, 'status.json'), { at: Date.now(), length: 0, tail: '' })
    await writeFile(join(dir, 'lease'), '', { flag: 'wx' })
    const entry = Bun.main.startsWith('/$bunfs/') ? [] : ['--no-install', '--no-env-file', '--config=/dev/null', Bun.main]
    const worker = Bun.spawn([process.execPath, ...entry, '--host-job', task.name], {
      cwd: this.home, detached: true, stdio: ['ignore', 'ignore', 'ignore'],
      env: { ...Bun.env, BANGENT_NODE_HOME: this.home },
    })
    worker.unref()
  }

  async follow(name: string, output: (text: string) => Promise<void>, signal: AbortSignal): Promise<number> {
    const dir = join(this.home, name)
    let length = 0
    let renewed = 0
    for (;;) {
      signal.throwIfAborted()
      const current = await status(dir)
      const delta = current.length - length
      if (delta > 0) {
        if (delta > current.tail.length) { await output('[earlier output omitted]\n') }
        await output(current.tail.slice(-delta))
        length = current.length
      }
      if (typeof current.exit === 'number') { return current.exit }
      if (current.exit === null || Date.now() - current.at > heartbeatMs) { throw new Error('Host job interrupted') }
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
    if (await Bun.file(join(dir, 'status.json')).exists()) {
      const deadline = Date.now() + heartbeatMs
      for (;;) {
        const current = await status(dir)
        if (current.exit !== undefined || Date.now() - current.at > heartbeatMs) { break }
        if (Date.now() > deadline) { throw new Error('Host job did not stop') }
        await Bun.sleep(50)
      }
    }
    await rm(dir, { recursive: true, force: true })
  }
}

// Only this job's supervisor owns the process group. Reconnecting clients never signal a saved PID.
export async function supervise(home: string, name: string): Promise<void> {
  if (!/^bangent-[a-f0-9-]{36}$/.test(name) || (await credentials(home)).executor !== 'host') { throw new Error('Invalid host job') }
  const job: unknown = JSON.parse(await readFile(join(home, 'active.json'), 'utf8'))
  if (!job || typeof job !== 'object' || !('name' in job) || job.name !== name || !('executor' in job) || job.executor !== 'host'
    || !('project' in job) || typeof job.project !== 'string') { throw new Error('No matching host job') }
  const dir = join(home, name)
  await writeFile(join(dir, 'started'), '', { flag: 'wx' })
  const file = join(dir, 'status.json')
  const leased = async () => Date.now() - (await stat(join(dir, 'lease'))).mtimeMs < leaseMs
  const current: Status = { at: Date.now(), length: 0, tail: '' }
  const root = join(home, 'projects', hash(job.project))
  const cwd = join(root, 'workspace')
  const { HOME, USER, LOGNAME, LANG, LC_ALL, PATH, TMPDIR, SHELL } = Bun.env
  try {
    if (!await leased()) { return }
    const shell = Bun.spawn(['/bin/bash', '-c', 'exec 2>&1; exec /bin/bash "$1"', 'bangent-node', join(root, 'job.sh')], {
      cwd, detached: true, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore',
      env: { HOME, USER, LOGNAME, LANG, LC_ALL, PATH, TMPDIR, SHELL, BANGENT_WORKSPACE: cwd, BANGENT_MOUNTS: join(dir, 'mounts') },
    })
    const stop = () => {
      try { process.kill(-shell.pid, 'SIGKILL') } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) { throw error }
      }
    }
    let lostOutput = false
    const drained = capture(shell.stdout, current).catch(() => { lostOutput = true })
    let completed = false
    try {
      let written = 0
      while (!lostOutput && await leased()) {
        if (shell.exitCode !== null || shell.signalCode !== null) { completed = true; break }
        if (written !== current.length || Date.now() - current.at > 2000) {
          written = current.length
          current.at = Date.now()
          await savePrivate(file, current)
        }
        await Bun.sleep(100)
      }
    } finally {
      // Background children can keep stdout open after Bash exits. Stop the group before draining it.
      stop()
      await drained
      const exit = await shell.exited
      if (completed && !lostOutput) { current.exit = exit }
    }
  } finally {
    await savePrivate(file, { ...current, exit: current.exit ?? null })
  }
}
