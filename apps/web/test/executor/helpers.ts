import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type ExecutorOptions, type LocalExecutor, openExecutor } from '../../server/executor'

const cleanups: (() => Promise<void> | void)[] = []

export async function cleanup(): Promise<void> {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn()
    } catch {}
  }
}

/** A temporary base directory holding `project/` and `data/`; removed after the test. */
export function tempBase(): { base: string; project: string; data: string } {
  const base = mkdtempSync(join(tmpdir(), 'bangent-ex-'))
  cleanups.push(() => rmSync(base, { recursive: true, force: true }))
  const project = join(base, 'project')
  mkdirSync(project)
  return { base, project, data: join(base, 'data') }
}

export async function open(options: ExecutorOptions): Promise<LocalExecutor> {
  const executor = await openExecutor(options)
  cleanups.push(() => executor.close())
  return executor
}

/** Live (non-zombie) pids whose process group is `pgid`, read from /proc. */
export function groupPids(pgid: number): number[] {
  const pids: number[] = []
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const raw = readFileSync(`/proc/${name}/stat`, 'utf8')
      const fields = raw.slice(raw.lastIndexOf(')') + 2).split(' ')
      if (Number(fields[2]) === pgid && fields[0] !== 'Z') pids.push(Number(name))
    } catch {}
  }
  return pids
}

export function alive(pid: number): boolean {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return raw.slice(raw.lastIndexOf(')') + 2)[0] !== 'Z'
  } catch {
    return false
  }
}

export async function until(check: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return true
    await Bun.sleep(20)
  }
  return check()
}

/** Starts `child.ts` with `args` and resolves with the JSON line it prints once its run is set up. */
export async function startHelper(script: string, args: unknown): Promise<{ proc: Bun.Subprocess; report: Record<string, any> }> {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, script), JSON.stringify(args)], { stdout: 'pipe', stderr: 'inherit' })
  cleanups.push(() => proc.kill('SIGKILL'))
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
  let text = ''
  while (!text.includes('\n')) {
    const { value, done } = await reader.read()
    if (done) throw new Error(`helper ${script} exited before reporting: ${text}`)
    text += new TextDecoder().decode(value)
  }
  return { proc, report: JSON.parse(text.slice(0, text.indexOf('\n'))) }
}
