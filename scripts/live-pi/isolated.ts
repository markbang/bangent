import { mkdirSync, readdirSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Keys } from './gateway'
import { model, provider, Rejected, requireThat, route } from './text'

export const loopback = '127.0.0.1'
export const origin = (port: number) => `http://${loopback}:${port}`

export function files(bridge: string) {
  return {
    models: { providers: { [provider]: {
      baseUrl: `${bridge}/v1`, api: 'openai-completions', apiKey: '$LIVE_PI_KEY', authHeader: true,
      compat: { supportsDeveloperRole: false }, models: [{ id: model, input: ['text'] }],
    } } },
    settings: { defaultProvider: provider, defaultModel: model, enabledModels: [route], cacheWarming: 'off',
      retry: { enabled: false, provider: { maxRetries: 0 } } },
  }
}

export function prepare(root: string, keys: Keys, ports: { agent: number; web: number; bridge: number }, browser: string) {
  function make(name: string) {
    const dir = join(root, name)
    mkdirSync(dir, { mode: 0o700 })
    return dir
  }
  function clean(role: string) {
    return { HOME: make(role), TMPDIR: make(`${role}/tmp`), PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TZ: 'UTC', NO_COLOR: '1' }
  }
  const pi = make('pi'), workspace = make('workspace')
  for (const [name, file] of Object.entries(files(origin(ports.bridge)))) {
    writeFileSync(join(pi, `${name}.json`), JSON.stringify(file), { mode: 0o600 })
  }
  const shared = { BANGENT_DB: join(root, 'db.sqlite'), BANGENT_AGENT_TOKEN: crypto.randomUUID(),
    BANGENT_ATTACHMENTS_ROOT: make('attachments'), BANGENT_BASE_URL: origin(ports.web) }
  return {
    agent: { ...clean('agent'), ...shared, LIVE_PI_KEY: keys.pi, PI_CODING_AGENT_DIR: pi, BANGENT_WORKSPACE_ROOT: workspace,
      BANGENT_PROVIDER: 'pi', PI_OFFLINE: '1', BANGENT_MEMORY_IDLE_MS: '0', BANGENT_AGENT_HOST: loopback, BANGENT_AGENT_PORT: String(ports.agent) },
    web: { ...clean('web'), ...shared, BANGENT_AGENT_URL: origin(ports.agent), PORT: String(ports.web), BANGENT_WEB_LOOPBACK: '1' },
    driver: { ...clean('driver'), BANGENT_BASE_URL: shared.BANGENT_BASE_URL, LIVE_DRIVER_KEY: keys.control,
      LIVE_CONTROL_SOCKET: join(root, 'control.sock'), CHROMIUM_PATH: browser, LIVE_EVIDENCE: make('driver/evidence') },
  }
}

type Role = keyof ReturnType<typeof prepare>
type Start = (role: Role, entry: string) => Bun.Subprocess

function signalGroup(child: Bun.Subprocess, name: NodeJS.Signals) {
  try {process.kill(-child.pid, name)} catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {throw error}
  }
}

async function reap(children: Array<Bun.Subprocess>) {
  for (const child of children) {signalGroup(child, 'SIGTERM')}
  const exited = Promise.all(children.map(child => child.exited))
  const graceful = await Promise.race([exited, Bun.sleep(5000)])
  for (const child of children) {signalGroup(child, 'SIGKILL')}
  await exited
  return !!graceful && graceful.every(code => code === 0)
}

// The marker is a queue barrier, written only after the last possible writer exits.
// A final directory listing alone misses a file created and removed within one tick.
export async function supervise(env: ReturnType<typeof prepare>, signal: AbortSignal, run: (start: Start, signal: AbortSignal) => Promise<void>) {
  const workspace = env.agent.BANGENT_WORKSPACE_ROOT
  const children: Array<Bun.Subprocess> = []
  const changed = new AbortController()
  const running = AbortSignal.any([signal, changed.signal])
  const marker = crypto.randomUUID()
  const barrier = Promise.withResolvers<void>()
  const watcher = watch(workspace, (_, filename) => {
    if (filename === marker) {barrier.resolve()}
    else {changed.abort(new Rejected('workspace-write'))}
  })
  watcher.on('error', () => changed.abort(new Rejected('workspace-watch')))
  function start(role: Role, entry: string) {
    running.throwIfAborted()
    const child = Bun.spawn([process.execPath, '--no-install', '--no-env-file', entry], {
      cwd: env[role].HOME, env: env[role], detached: true,
      stdio: [role === 'driver' ? 'inherit' : 'ignore', 'ignore', 'ignore'],
    })
    children.push(child)
    return child
  }
  let graceful = false
  try {
    try {
      running.throwIfAborted()
      await run(start, running)
    } finally {graceful = await reap(children)}
  } finally {
    try {
      changed.signal.throwIfAborted()
      requireThat(!readdirSync(workspace).length, 'workspace-write')
      writeFileSync(join(workspace, marker), '', { flag: 'wx' })
      await Promise.race([barrier.promise, Bun.sleep(3000).then(() => {throw new Rejected('workspace-watch')})])
      changed.signal.throwIfAborted()
    } finally {watcher.close()}
    unlinkSync(join(workspace, marker))
  }
  signal.throwIfAborted()
  requireThat(graceful, 'child-exit')
}
