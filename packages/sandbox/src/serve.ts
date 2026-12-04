import { createSandboxService } from './service'

const token = process.env.BANGENT_SANDBOX_TOKEN ?? ''
if (token.length < 16) {
  process.stderr.write('bangent sandbox: set BANGENT_SANDBOX_TOKEN to the secret the agent sends (at least 16 characters).\n')
  process.exit(1)
}
// Nothing the agent starts may read the secret back.
delete process.env.BANGENT_SANDBOX_TOKEN
const rawPort = process.env.BANGENT_SANDBOX_PORT
const port = Number(rawPort ?? 49_123)
if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) {
  process.stderr.write(`bangent sandbox: BANGENT_SANDBOX_PORT must be a TCP port, got ${JSON.stringify(rawPort)}.\n`)
  process.exit(1)
}
const service = createSandboxService({ token })
const server = Bun.serve({ port, hostname: process.env.BANGENT_SANDBOX_HOST ?? '0.0.0.0', idleTimeout: 0, fetch: (request) => service.fetch(request) })
process.stdout.write(`bangent sandbox listening on ${server.url}\n`)
let stopping = false
const stop = () => {
  if (stopping) {return}
  stopping = true
  void server.stop(true).then(() => service.close()).then(() => process.exit(0), () => process.exit(1))
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {process.once(signal, stop)}
