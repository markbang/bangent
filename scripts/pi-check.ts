/**
 * Real-credential preflight: runs the pinned Pi once against Anthropic with the credential the server would pick and a
 * one-word prompt, and reports the model and how long it took. No tools, context files, extensions, skills, themes, MCP or
 * approval; private state; the credential only in Pi's allowlisted environment. Prints whether each source is set, never a
 * value. With no credential source it says so and exits 0 without sending a network request.
 *
 *   bun run pi:check   (ANTHROPIC_API_KEY, ANTHROPIC_OAUTH_TOKEN, ANTHROPIC_AUTH_TOKEN or BANGENT_PI_AGENT_DIR; BANGENT_PI_MODEL)
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { anthropicProvider, credentialVariables } from '../apps/web/server/local/provider'
import { piEnv, resolvePiCli } from '../apps/web/server/pi'

for (const name of credentialVariables) console.log(`${name}: ${process.env[name] ? 'present' : 'missing'}`)
console.log(`BANGENT_PI_AGENT_DIR: ${process.env.BANGENT_PI_AGENT_DIR ? 'set' : 'unset'}`)

const chosen = anthropicProvider(process.env)
if ('error' in chosen) {
  if (chosen.missing) {
    console.log(`pi:check: ${chosen.error}.`)
    console.log('No network request was sent.')
    process.exit(0)
  }
  console.error(`pi:check: ${chosen.error}. No network request was sent.`)
  process.exit(1)
}
const { provider, credential } = chosen
const secrets = credentialVariables.flatMap((name) => (process.env[name] ? [process.env[name]!] : []))
const redact = (text: string) => secrets.reduce((out, secret) => out.split(secret).join('[redacted]'), text)
console.log(`credential: ${credential}`)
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
