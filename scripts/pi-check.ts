/**
 * Real-model preflight: runs the pinned Pi once on its agent directory, as the server and the `pi` CLI find it
 * (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`), on the model a new session starts on, with a one-word prompt, and reports the
 * model and how long it took. No tools, context files or resources. Prints the providers in `models.json`, never a key. With
 * no model it says so and exits 0 without sending a network request.
 *
 *   bun run pi:check
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentDir, probePi, resolveNode, resolvePiCli } from '../packages/server/src/pi'
import { piAgentDir } from '../packages/server/src/service'

const agent = new AgentDir(piAgentDir(process.env))
console.log(`agent directory: ${agent.path}`)
let providers: string[]
try {
  providers = Object.keys(agent.models().providers)
} catch (error) {
  console.error(`pi:check: ${error instanceof Error ? error.message : String(error)} No network request was sent.`)
  process.exit(1)
}
console.log(`providers in models.json: ${providers.length === 0 ? 'none' : providers.join(', ')}`)

const env = Object.fromEntries(Object.entries({ ...process.env, PI_CODING_AGENT_DIR: agent.path, PI_SKIP_VERSION_CHECK: '1' }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
const scratch = mkdtempSync(join(tmpdir(), 'bangent-pi-check-'))
let exitCode = 1
try {
  const probe = await probePi({ cwd: scratch, args: [], env })
  for (const warning of probe.warnings) console.log(warning)
  if (probe.model === undefined) {
    console.log(`pi:check: no model is available: add a provider and its key in Settings or in ${agent.modelsPath}.`)
    console.log('No network request was sent.')
    exitCode = 0
  } else {
    const argv = [resolveNode(), resolvePiCli(), '--print', '--no-session', '--no-tools', '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-mcp', '--no-approve', 'Hi']
    const redact = (text: string) => agent.secrets().reduce((out, secret) => out.split(secret).join('[redacted]'), text)
    const started = performance.now()
    const pi = Bun.spawn(argv, { cwd: scratch, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
    const timer = setTimeout(() => pi.kill('SIGKILL'), 120_000)
    const [stdout, stderr, code] = await Promise.all([new Response(pi.stdout).text(), new Response(pi.stderr).text(), pi.exited])
    clearTimeout(timer)
    console.log(`model: ${probe.model.provider}/${probe.model.id}`)
    console.log(`elapsed: ${Math.round(performance.now() - started)} ms`)
    if (code !== 0) {
      console.error(`pi:check: Pi exited with ${pi.signalCode ?? `code ${code}`}`)
      if (stderr.trim() !== '') console.error(redact(stderr.trim()))
    } else {
      console.log(`reply: ${JSON.stringify(redact(stdout.trim()).slice(0, 200))}`)
      console.log('pi:check: ok')
      exitCode = 0
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
process.exit(exitCode)
