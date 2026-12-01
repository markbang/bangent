/**
 * Start the private agent, API and Vite together. Arguments go to Vite, e.g. `bun dev --port 3100`.
 * `--production` starts the built web/API entry instead of Vite and the dev API.
 */
import { join } from 'node:path'

const web = join(import.meta.dir, '..', 'apps', 'web')
const serve = join(import.meta.dir, '..', 'packages', 'server', 'src', 'serve.ts')
const production = process.argv[2] === '--production'
const apiPort = (production ? process.env.PORT : process.env.BANGENT_API_PORT) || (production ? '3000' : '3001')
const agentPort = process.env.BANGENT_AGENT_PORT || '3002'
const env = { ...process.env, BANGENT_API_PORT: apiPort, BANGENT_AGENT_PORT: agentPort,
  BANGENT_AGENT_TOKEN: process.env.BANGENT_AGENT_TOKEN || crypto.randomUUID(), BANGENT_AGENT_URL: `http://127.0.0.1:${agentPort}`,
  BANGENT_BASE_URL: process.env.BANGENT_BASE_URL || `http://127.0.0.1:${apiPort}` }

const children: Array<[string, Bun.Subprocess]> = []
let stopping = false

/**
 * Vite's worker tree leads its own process group, so stopping it also stops what it started. Production's two processes
 * stay in this group: whoever pipes our output and kills us then closes the pipe too, instead of waiting on an orphan.
 */
const ownGroup = !production

function start(name: string, argv: Array<string>): void {
  if (stopping) {return}
  try {
    children.push([name, Bun.spawn(argv, { cwd: web, env, stdio: ['inherit', 'inherit', 'inherit'], detached: ownGroup })])
  } catch (error) {
    process.stderr.write(`bun dev: ${name} did not start: ${error instanceof Error ? error.message : String(error)}\n`)
    void stop(1)
  }
}

start('agent', [process.execPath, join(web, '../../packages/agent/src/serve.ts')])
start('api', [process.execPath, production ? join(web, 'server.ts') : serve])
if (!production) {start('vite', [process.execPath, 'run', 'dev', ...process.argv.slice(2)])}

function signalGroup(child: Bun.Subprocess, name: NodeJS.Signals) {
  if (child.exitCode === null && child.signalCode === null) {
    try {
      if (ownGroup) {process.kill(-child.pid, name)}
      else {child.kill(name)}
    } catch {
      // The child may have already exited.
    }
  }
}

async function stop(code: number): Promise<void> {
  if (stopping) {return}
  stopping = true
  for (const [, child] of children) {signalGroup(child, 'SIGTERM')}
  const exited = Promise.all(children.map(([, child]) => (child.exitCode !== null || child.signalCode !== null ? undefined : child.exited)))
  const late = Bun.sleep(5000).then(() => 'late' as const)
  if ((await Promise.race([exited, late])) === 'late') {
    for (const [, child] of children) {signalGroup(child, 'SIGKILL')}
  }
  process.exit(code)
}

async function watch(name: string, child: Bun.Subprocess): Promise<void> {
  const code = await child.exited
  if (stopping) {return}
  process.stderr.write(`bun dev: ${name} exited (${child.signalCode ?? `code ${code}`}); stopping the other\n`)
  await stop(code)
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {process.on(signal, () => void stop(0))}

await Promise.all(children.map(([name, child]) => watch(name, child)))
