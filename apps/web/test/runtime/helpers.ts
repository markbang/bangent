import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type LocalRuntime, openRuntime, type RuntimeOptions } from '../../server/runtime'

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
  const base = mkdtempSync(join(tmpdir(), 'bangent-rt-'))
  cleanups.push(() => {
    chmodSync(base, 0o700)
    rmSync(base, { recursive: true, force: true })
  })
  const project = join(base, 'project')
  mkdirSync(project)
  return { base, project, data: join(base, 'data') }
}

export async function open(data: string, options: Omit<RuntimeOptions, 'dataDir'> = {}): Promise<LocalRuntime> {
  const runtime = await openRuntime({ dataDir: data, ...options })
  cleanups.push(() => runtime.close())
  return runtime
}

export async function rejection(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  return promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    (error: Error & { code?: string }) => error,
  )
}

export const childScript = join(import.meta.dir, 'child.ts')

/** Runs `child.ts` in its own process; resolves with its first JSON line, or `null` if it died without one. */
export async function startChild(args: unknown): Promise<{ proc: Bun.Subprocess; report: Record<string, any> | null }> {
  const proc = Bun.spawn([process.execPath, childScript, JSON.stringify(args)], { stdout: 'pipe', stderr: 'inherit' })
  cleanups.push(() => proc.kill('SIGKILL'))
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
  let text = ''
  while (!text.includes('\n')) {
    const { value, done } = await reader.read()
    if (done) return { proc, report: null }
    text += new TextDecoder().decode(value)
  }
  return { proc, report: JSON.parse(text.slice(0, text.indexOf('\n'))) }
}
