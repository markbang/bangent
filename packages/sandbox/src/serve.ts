import { createSandboxService } from './service'

const token = process.env.BANGENT_SANDBOX_TOKEN ?? ''
if (token.length < 16) {
  process.stderr.write('bangent sandbox: set BANGENT_SANDBOX_TOKEN to the secret the server sends (at least 16 characters).\n')
  process.exit(1)
}
// Nothing the agent starts may read the secret back.
delete process.env.BANGENT_SANDBOX_TOKEN
const port = Number(process.env.BANGENT_SANDBOX_PORT ?? 49_123)
const service = createSandboxService({ token })
const server = Bun.serve({ port, hostname: process.env.BANGENT_SANDBOX_HOST ?? '0.0.0.0', idleTimeout: 0, fetch: (request) => service.fetch(request) })
process.stdout.write(`bangent sandbox listening on ${server.url}\n`)
