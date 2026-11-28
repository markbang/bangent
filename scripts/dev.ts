/**
 * `bun dev`: the Bun API (`packages/server/src/serve.ts`, port `BANGENT_API_PORT`, default 3001) and Vite (port 3000, `/api` proxied
 * to the API) as one command. Arguments go to Vite, e.g. `bun dev --port 3100`. Ctrl-C or SIGTERM stops both; if either
 * exits, the other is stopped and `bun dev` exits with its status.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { join } from 'node:path'

const web = join(import.meta.dir, '..', 'apps', 'web')
const serve = join(import.meta.dir, '..', 'packages', 'server', 'src', 'serve.ts')
const env = { ...process.env, BANGENT_API_PORT: process.env.BANGENT_API_PORT || '3001' }

/** Each child leads its own process group, so stopping it also stops what it started (Vite's workers, Bun's script runner). */
const start = (name: string, argv: string[]): ChildProcess => spawn(argv[0]!, argv.slice(1), { cwd: web, env, stdio: 'inherit', detached: true }).on('error', (error) => {
  console.error(`bun dev: ${name} did not start: ${error.message}`)
  void stop(1)
})

const children: [string, ChildProcess][] = [
  ['api', start('api', [process.execPath, serve])],
  ['vite', start('vite', [process.execPath, 'run', 'dev', ...process.argv.slice(2)])],
]

let stopping = false
async function stop(code: number): Promise<void> {
  if (stopping) return
  stopping = true
  const signal = (child: ChildProcess, name: NodeJS.Signals) => {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, name)
      } catch {}
    }
  }
  for (const [, child] of children) signal(child, 'SIGTERM')
  const exited = Promise.all(children.map(([, child]) => (child.exitCode !== null || child.signalCode !== null ? undefined : new Promise((resolve) => child.once('exit', resolve)))))
  const late = Bun.sleep(5_000).then(() => 'late' as const)
  if ((await Promise.race([exited, late])) === 'late') for (const [, child] of children) signal(child, 'SIGKILL')
  process.exit(code)
}

for (const [name, child] of children) {
  child.on('exit', (code, signal) => {
    if (stopping) return
    console.error(`bun dev: ${name} exited (${signal ?? `code ${code}`}); stopping the other`)
    void stop(code ?? 1)
  })
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void stop(0))
