/**
 * Start the private agent, API and Vite together. Arguments go to Vite, e.g. `bun dev --port 3100`.
 * `--production` starts the built web/API entry instead of Vite and the dev API.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path'

const web = join(import.meta.dir, '..', 'apps', 'web')
const serve = join(import.meta.dir, '..', 'packages', 'server', 'src', 'serve.ts')
const production = process.argv[2] === '--production'
const apiPort = (production ? process.env.PORT : process.env.BANGENT_API_PORT) || (production ? '3000' : '3001')
const agentPort = process.env.BANGENT_AGENT_PORT || '3002'
const env = { ...process.env, BANGENT_API_PORT: apiPort, BANGENT_AGENT_PORT: agentPort,
  BANGENT_AGENT_TOKEN: process.env.BANGENT_AGENT_TOKEN || crypto.randomUUID(), BANGENT_AGENT_URL: `http://127.0.0.1:${agentPort}`,
  BANGENT_BASE_URL: process.env.BANGENT_BASE_URL || `http://127.0.0.1:${apiPort}` }

/** Each child leads its own process group, so stopping it also stops what it started (Vite's workers, Bun's script runner). */
const start = (name: string, argv: Array<string>): ChildProcess => spawn(argv[0], argv.slice(1), { cwd: web, env, stdio: 'inherit', detached: true }).on('error', (error) => {
  process.stderr.write(`bun dev: ${name} did not start: ${error.message}\n`)
  void stop(1)
})

const children: Array<[string, ChildProcess]> = [
  ['agent', start('agent', [process.execPath, join(web, '../../packages/agent/src/serve.ts')])],
  ['api', start('api', [process.execPath, production ? join(web, 'server.ts') : serve])],
  ...(!production ? [['vite', start('vite', [process.execPath, 'run', 'dev', ...process.argv.slice(2)])] as [string, ChildProcess]] : []),
]

function signalGroup(child: ChildProcess, name: NodeJS.Signals) {
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, name)
    } catch {
      // The process group may have already exited.
    }
  }
}

let stopping = false
async function stop(code: number): Promise<void> {
  if (stopping) {return}
  stopping = true
  for (const [, child] of children) {signalGroup(child, 'SIGTERM')}
  const exited = Promise.all(children.map(([, child]) => (child.exitCode !== null || child.signalCode !== null ? undefined : new Promise<void>((resolve) => { child.once('exit', () => resolve()) }))))
  const late = Bun.sleep(5000).then(() => 'late' as const)
  if ((await Promise.race([exited, late])) === 'late') {
    for (const [, child] of children) {signalGroup(child, 'SIGKILL')}
  }
  process.exit(code)
}

for (const [name, child] of children) {
  child.on('exit', (code, signal) => {
    if (stopping) {return}
    process.stderr.write(`bun dev: ${name} exited (${signal ?? `code ${code}`}); stopping the other\n`)
    void stop(code ?? 1)
  })
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {process.on(signal, () => void stop(0))}
