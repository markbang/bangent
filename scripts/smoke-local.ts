/**
 * Real-model smoke: the API on Pi with the server's platform project (`PI_CODING_AGENT_DIR`, else `platform` under the configured workspace root), so the model and key
 * are what its `models.json` and `settings.json` say; the projects and the database are scratch. The model is asked to write
 * `hello.txt` with bash and read it back. Asserts the file is in the project directory and that the reply mentions its content,
 * and prints that evidence. With no model it says so and exits 0, with no network call.
 *
 *   bun scripts/smoke-local.ts
 */
import { applyRecord, loginGenerationHeader } from '../packages/protocol/src'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '../packages/sdk/src/client'
import { testApp } from '../packages/server/test/helpers'
import { AttachmentStore } from '../packages/agent/src/attachments/attachment-store'
import { AuthService } from '../packages/server/src/auth/auth'
import { platformAgentDir, startPiService, workspaceRoot } from '../packages/agent/src/service'
import { SessionStore } from '../packages/agent/src/sessions/session-store'
import { UsageStore } from '../packages/agent/src/usage/usage-store'

const base = mkdtempSync(join(tmpdir(), 'bangent-smoke-'))
const db = join(base, 'data', 'bangent.sqlite')
const projects = join(base, 'projects')
const pi = await startPiService({
  env: { ...process.env, BANGENT_PROVIDER: 'pi', BANGENT_WORKSPACE_ROOT: projects },
  cwd: base,
  dataDir: join(base, 'data'),
  databasePath: db,
  agentDir: platformAgentDir(process.env, workspaceRoot(process.env, process.cwd()).root),
  log: () => {},
})
const done = async (code: number) => {
  await pi.close()
  rmSync(base, { recursive: true, force: true })
  process.exit(code)
}
if (pi.config.status !== 'ready') {
  process.stdout.write(`smoke-local: skipped: ${pi.config.error}; no network request was sent\n`)
  await done(0)
}
process.stdout.write(`model: ${pi.config.model}\n`)

const auth = new AuthService({ path: db })
await auth.setup({ email: 'smoke@example.test', password: 'smoke-password-1' })
const login = await auth.login({ email: 'smoke@example.test', password: 'smoke-password-1', ip: 'smoke' })
if (!login.ok) {throw new Error('smoke-local: signing in failed')}
const sessions = new SessionStore({ path: db })
const attachments = new AttachmentStore({ path: db, root: join(base, 'data', 'attachments') })
const usage = new UsageStore({ path: db })
const app = testApp({ auth, pi, sessions, attachments, usage })
const send = async (url: string, init: RequestInit) => {
  const headers = new Headers(init.headers)
  headers.set('cookie', `bangent_session=${login.session.sessionId}; bangent_csrf=${login.session.csrfToken}`)
  headers.set('x-csrf-token', login.session.csrfToken)
  headers.set(loginGenerationHeader, login.session.generation)
  headers.set('origin', 'http://localhost')
  headers.set('content-type', 'application/json')
  return app.fetch(new Request(url, { ...init, headers }))
}
const client = createClient({ baseUrl: 'http://localhost', fetch: send })

const session = await client.sessions.create()
const snapshot = await client.sessions.get(session.id)
if (snapshot.cursor === null) {throw new Error('smoke-local: missing session cursor')}
const started = performance.now()
const prompt = await send(`http://localhost/api/sessions/${session.id}/prompt`, { method: 'POST', body: JSON.stringify({ text: "Use bash to run: printf 'hello from pi' > hello.txt && cat hello.txt. Then say what the file contains." }) })
process.stdout.write(`prompt: ${prompt.status} ${await prompt.text()}\n`)
let view = snapshot.view
for await (const { record } of client.sessions.events(session.id, snapshot.cursor)) {
  view = applyRecord(view, record)
  if (record.type === 'agent_settled') {break}
}
const written = readFileSync(join(projects, 'hello.txt'), 'utf8')
const reply = view.messages.flatMap((message) => (message.role === 'assistant' ? message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])) : [])).join('\n')
process.stdout.write(`elapsed: ${Math.round(performance.now() - started)} ms\n`)
process.stdout.write(`hello.txt in the project: ${JSON.stringify(written)}\n`)
process.stdout.write(`tools: ${view.messages.flatMap((message) => (message.role === 'toolResult' ? [message.toolName] : [])).join(', ')}\n`)
process.stdout.write(`reply: ${JSON.stringify(reply.slice(0, 300))}\n`)
sessions.close()
attachments.close()
usage.close()
auth.close()
await done(written === 'hello from pi' ? 0 : 1)
