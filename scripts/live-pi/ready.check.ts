import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { loopback, prepare } from './isolated'
import { ports, runProduct } from './run'
import { Rejected, requireThat } from './text'

const chrome = process.env.CHROMIUM_PATH
requireThat(import.meta.main && process.env.BANGENT_READY_CHECK === 'offline' && !process.env.CI &&
  !Object.keys(process.env).some(key => key.startsWith('COHUB_')) && !!chrome, 'offline-only')
const root = mkdtempSync('/tmp/bangent-ready-')
const stop = new AbortController()
let attempts = 0, stage = 'startup'
try {
  // No control socket, SDK, budget or successful model response exists in this check.
  const sink = Bun.serve({ hostname: loopback, port: 0, fetch() {
    attempts++
    stop.abort()
    return new Response(null, { status: 403 })
  } })
  try {
    requireThat(!!sink.port, 'sink-port')
    const env = prepare(root, { pi: crypto.randomUUID(), control: crypto.randomUUID() }, { ...await ports(), bridge: sink.port }, realpathSync(chrome))
    const file = join(env.driver.LIVE_EVIDENCE, 'stage')
    try {
      await runProduct(env, join(import.meta.dir, 'ready-driver.ts'), AbortSignal.any([stop.signal, AbortSignal.timeout(120_000)]), stop, () => {
        stage = 'shutdown'
      })
    } finally {
      requireThat(attempts === 0, 'inference-attempt')
      if (existsSync(file)) {
        const result = readFileSync(file, 'utf8')
        requireThat(result === 'ready', /^(guard:)?[a-z-]+$/.test(result) ? result : 'driver-stage')
      }
    }
    requireThat(existsSync(file) && existsSync(env.agent.BANGENT_DB), 'missing-proof')
  } finally {await sink.stop(true)}
} catch (error) {
  process.stderr.write(`offline: ${Rejected.reason(error, stage)}\n`)
  process.exitCode = 1
} finally {rmSync(root, { recursive: true, force: true })}
requireThat(!existsSync(root), 'cleanup')
if (!process.exitCode) {process.stdout.write(`pi=ready setup=201 composer=focused prompts=0 bridgeRequests=${attempts} exit=clean root=removed\n`)}
