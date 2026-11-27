/**
 * Real-key preflight: runs the pinned Pi once against Anthropic with `ANTHROPIC_API_KEY` and a one-word prompt, and reports
 * the model and how long it took. No tools, context files, extensions, skills, themes, MCP or approval; private state; the
 * key only in Pi's allowlisted environment. Without the key it says so and exits 0, with no network call.
 *
 *   ANTHROPIC_API_KEY=... bun run pi:check   (BANGENT_PI_MODEL picks the model)
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { anthropicProvider } from '../apps/web/server/local/provider'
import { piEnv, resolvePiCli } from '../apps/web/server/pi'

const key = process.env.ANTHROPIC_API_KEY ?? ''
if (key === '') {
  console.log('ANTHROPIC_API_KEY: missing')
  console.log('Export ANTHROPIC_API_KEY and rerun `bun run pi:check`. No network call was made.')
  process.exit(0)
}
console.log('ANTHROPIC_API_KEY: present')

const redact = (text: string) => text.split(key).join('[redacted]')
const chosen = anthropicProvider(process.env)
if ('error' in chosen) {
  console.error(`pi:check: ${chosen.error}`)
  process.exit(1)
}
const { provider } = chosen
const node = Bun.which('node')
if (!node) {
  console.error('pi:check: node is not on PATH; Pi runs with Node')
  process.exit(1)
}

const state = mkdtempSync(join(tmpdir(), 'bangent-pi-check-'))
let exitCode = 1
try {
  for (const dir of ['home', 'tmp', 'project']) mkdirSync(join(state, dir), { mode: 0o700 })
  const env = Object.fromEntries(Object.entries(piEnv(state, provider)).filter((entry): entry is [string, string] => entry[1] !== null))
  const argv = [
    node,
    resolvePiCli(),
    '--print',
    '--no-session',
    '--no-tools',
    '--no-context-files',
    '--no-extensions',
    '--no-skills',
    '--no-prompt-templates',
    '--no-themes',
    '--no-mcp',
    '--no-approve',
    '--provider',
    provider.provider,
    '--model',
    provider.model,
    'Hi',
  ]
  const started = performance.now()
  const pi = Bun.spawn(argv, { cwd: join(state, 'project'), env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const timer = setTimeout(() => pi.kill('SIGKILL'), 120_000)
  const [stdout, stderr, code] = await Promise.all([new Response(pi.stdout).text(), new Response(pi.stderr).text(), pi.exited])
  clearTimeout(timer)
  const elapsedMs = Math.round(performance.now() - started)
  console.log(`model: ${provider.provider}/${provider.model}`)
  console.log(`elapsed: ${elapsedMs} ms`)
  if (code !== 0) {
    console.error(`pi:check: Pi exited with ${pi.signalCode ?? `code ${code}`}`)
    if (stderr.trim() !== '') console.error(redact(stderr.trim()))
  } else {
    console.log(`reply: ${JSON.stringify(redact(stdout.trim()).slice(0, 200))}`)
    console.log('pi:check: ok')
    exitCode = 0
  }
} finally {
  rmSync(state, { recursive: true, force: true })
}
process.exit(exitCode)
