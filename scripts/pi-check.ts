/**
 * Real-model preflight: runs the pinned Pi once on the server's agent directory (`PI_CODING_AGENT_DIR`, else `agent` beside
 * `BANGENT_DB`), on the model a new session starts on, with a one-word prompt, and reports the model and how long it took. No
 * tools, context files or resources. Prints the providers in `models.json`, never a key. With no model it says so and exits 0
 * without sending a network request.
 *
 *   bun run pi:check
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createAgentSessionFromServices, createAgentSessionServices, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import { defaultDatabasePath } from '../packages/server/src/db/database'
import { AgentDir, probePi } from '../packages/server/src/pi'
import { platformAgentDir } from '../packages/server/src/service'

const agent = new AgentDir(platformAgentDir(process.env, dirname(resolve(defaultDatabasePath()))))
console.log(`agent directory: ${agent.path}`)
let providers: string[]
try {
  providers = Object.keys(agent.models().providers)
} catch (error) {
  console.error(`pi:check: ${error instanceof Error ? error.message : String(error)} No network request was sent.`)
  process.exit(1)
}
console.log(`providers in models.json: ${providers.length === 0 ? 'none' : providers.join(', ')}`)

const redact = (text: string) => agent.secrets().reduce((out, secret) => out.split(secret).join('[redacted]'), text)
const scratch = mkdtempSync(join(tmpdir(), 'bangent-pi-check-'))
let exitCode = 1
try {
  const probe = await probePi({ cwd: scratch, agentDir: agent.path })
  for (const warning of probe.warnings) console.log(redact(warning))
  if (probe.model === undefined) {
    console.log(`pi:check: no model is available: add a provider and its key in Settings or in ${agent.modelsPath}.`)
    console.log('No network request was sent.')
    exitCode = 0
  } else {
    const services = await createAgentSessionServices({
      cwd: scratch,
      agentDir: agent.path,
      settingsManager: SettingsManager.create(scratch, agent.path, { projectTrusted: false }),
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true },
    })
    const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(scratch), noTools: 'all' })
    const started = performance.now()
    await Promise.race([session.prompt('Hi'), Bun.sleep(120_000).then(() => session.abort())])
    console.log(`model: ${probe.model.provider}/${probe.model.id}`)
    console.log(`elapsed: ${Math.round(performance.now() - started)} ms`)
    const last = session.messages.at(-1)
    if (last?.role === 'assistant' && last.stopReason !== 'error' && last.stopReason !== 'aborted') {
      console.log(`reply: ${JSON.stringify(redact(session.getLastAssistantText() ?? '').slice(0, 200))}`)
      console.log('pi:check: ok')
      exitCode = 0
    } else {
      const reason = last?.role === 'assistant' ? (last.errorMessage ?? last.stopReason) : 'no reply'
      console.error(`pi:check: ${redact(String(reason))}`)
    }
    session.dispose()
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
process.exit(exitCode)
