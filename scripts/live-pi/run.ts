import { accessSync, constants, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { gateway, official } from './gateway'
import type { Evidence } from './gateway'
import { loopback, origin, prepare, supervise } from './isolated'
import { maxBytes, Rejected, requireThat, route } from './text'

const repo = resolve(import.meta.dir, '../..')
export type Options = Evidence & {
  signal?: AbortSignal
  collect?: (directory: string) => Promise<void>
}

export function preflight(env: Record<string, string | undefined>) {
  const { COHUB_SPACE_ID: spaceId, BANGENT_LIVE_SPACE: target, BANGENT_LIVE_BUDGET: budgetDir,
    BANGENT_LIVE_SDK_ROOT: sdkRoot, CHROMIUM_PATH: browserPath } = env
  requireThat(!env.CI && env.BANGENT_LIVE_PI === `authorized-platform:${route}` && !!target && spaceId === target, 'not-authorized')
  requireThat(!Object.keys(env).some(k => /^(?:https?_proxy|all_proxy|bun_verbose_fetch|node_debug|sslkeylogfile|node_extra_ca_certs|ssl_cert_file|node_tls_reject_unauthorized)$/i.test(k)), 'unsafe-environment')
  requireThat(!!budgetDir && !!sdkRoot && !!browserPath && [budgetDir, sdkRoot, browserPath].every(isAbsolute), 'paths')
  // One reviewed grant across candidate heads. Neither self-declaring the current UUID
  // nor changing the storage path can authorize a new target or restart the budget.
  const fingerprint = Bun.SHA256.hash([target, budgetDir, sdkRoot, browserPath].join('|'), 'hex')
  requireThat(fingerprint === 'af7f09d9a323eb779f835578385da5e2adb6c7712fb0ef33b7c070b40fa7ff60', 'grant')
  requireThat(realpathSync(budgetDir) === budgetDir, 'budget-path')
  return { spaceId, target, budgetDir, sdkRoot, browserPath }
}

async function healthy(url: string, running: AbortSignal, reason: string) {
  const signal = AbortSignal.any([running, AbortSignal.timeout(45_000)])
  for (;;) {
    requireThat(!signal.aborted, reason)
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) }).catch(() => null)
    if (response) {
      requireThat(response.ok, reason)
      return
    }
    await Bun.sleep(100)
  }
}

function portOf(server: { port: number | undefined }) {
  requireThat(!!server.port, 'loopback-port')
  return server.port
}

const reservePort = () => Bun.serve({ hostname: loopback, port: 0, fetch: () => new Response(null, { status: 403 }) })

export async function ports() {
  const agent = reservePort()
  try {
    const web = reservePort()
    try {return { web: portOf(web), agent: portOf(agent) }} finally {await web.stop(true)}
  } finally {await agent.stop(true)}
}

export async function runProduct(env: ReturnType<typeof prepare>, driver: string, signal: AbortSignal, stop: AbortController, seal: () => void) {
  await supervise(env, signal, async (start, running) => {
    const lost = new AbortController()
    const exited = () => lost.abort()
    const alive = AbortSignal.any([running, lost.signal])
    const interrupted = Promise.withResolvers<number>()
    const interrupt = () => {stop.abort(); interrupted.resolve(-1)}
    alive.addEventListener('abort', interrupt, { once: true })
    try {
      const agent = start('agent', join(repo, 'packages/agent/src/serve.ts'))
      void agent.exited.then(exited)
      await healthy(`${env.web.BANGENT_AGENT_URL}/health`, alive, 'agent-health')
      const web = start('web', join(repo, 'apps/web/server.ts'))
      void web.exited.then(exited)
      await healthy(`${env.driver.BANGENT_BASE_URL}/api/health`, alive, 'web-health')
      const browser = start('driver', driver)
      const code = await Promise.race([interrupted.promise, browser.exited])
      seal()
      requireThat(!lost.signal.aborted, 'service-exit')
      requireThat(!alive.aborted && code === 0, 'driver')
    } finally {alive.removeEventListener('abort', interrupt)}
  })
}

/** One approved case. Only the supervisor imports Cohub. No child gets the supervisor's environment. */
export async function runCase(options: Options) {
  const grant = preflight(process.env)
  const driver = join(import.meta.dir, 'browser.ts')
  requireThat(realpathSync(driver) === driver, 'driver-path')
  accessSync(join(repo, 'apps/web/dist/server/server.js'))
  accessSync(grant.browserPath, constants.X_OK)
  const root = mkdtempSync('/tmp/bangent-live-')
  const keys = { pi: crypto.randomUUID(), control: crypto.randomUUID() }
  const signals = ['SIGINT', 'SIGHUP', 'SIGTERM'] as const
  const cancel = new AbortController()
  const abort = () => cancel.abort()
  let failure: string | undefined
  for (const name of signals) {process.on(name, abort)}
  try {
    const gate = gateway(await official(grant.sdkRoot), grant, keys, grant.budgetDir, options)
    const signal = AbortSignal.any([cancel.signal, gate.stop.signal, AbortSignal.timeout(1_200_000), ...(options.signal ? [options.signal] : [])])
    signal.throwIfAborted()
    const error = () => {gate.fail(new Rejected('gateway')); return new Response('denied', { status: 400 })}
    const bridge = Bun.serve({ hostname: loopback, port: 0, idleTimeout: 0, maxRequestBodySize: maxBytes, error,
      fetch(req, server) {return gate.handle(req, origin(portOf(server)))},
    })
    try {
      const env = prepare(root, keys, { ...await ports(), bridge: portOf(bridge) }, realpathSync(grant.browserPath))
      const control = Bun.serve({ unix: env.driver.LIVE_CONTROL_SOCKET, maxRequestBodySize: 1024, fetch: gate.control, error })
      try {
        await runProduct(env, driver, signal, gate.stop, gate.seal)
      } finally {await control.stop(true)}
      signal.throwIfAborted()
      return gate.verify()
    } finally {
      gate.stop.abort()
      await bridge.stop(true)
      failure = gate.failure
    }
  } catch (error) {
    const reason = failure ?? Rejected.reason(error, 'startup-or-interruption')
    if (!failure) {options.record({ event: 'failed', at: Date.now(), reason })}
    throw new Rejected(reason)
  } finally {
    try {
      const evidence = join(root, 'driver/evidence')
      if (existsSync(evidence)) {await options.collect?.(evidence)}
    } finally {
      rmSync(root, { recursive: true, force: true })
      for (const name of signals) {process.off(name, abort)}
    }
  }
}
