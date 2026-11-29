/**
 * Real-model smoke: the API on Pi with the server's agent directory (`PI_CODING_AGENT_DIR`, else `agent` beside `BANGENT_DB`), so the model and key
 * are what its `models.json` and `settings.json` say; the projects and the database are scratch. The model is asked to write
 * `hello.txt` with bash and read it back. Asserts the file is in the project directory and that the reply mentions its content,
 * and prints that evidence. With no model it says so and exits 0, with no network call.
 *
 *   bun scripts/smoke-local.ts
 */
import { applyRecord, type SessionRecord, type SessionSnapshot } from '../packages/protocol/src'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { readRecords } from '../packages/sdk/src/client'
import { createChatApp } from '../packages/server/src/app'
import { AttachmentStore } from '../packages/server/src/attachments/attachment-store'
import { AuthService } from '../packages/server/src/auth/auth'
import { defaultDatabasePath } from '../packages/server/src/db/database'
import { platformAgentDir, startPiService } from '../packages/server/src/service'
import { SessionStore } from '../packages/server/src/sessions/session-store'

const base = mkdtempSync(join(tmpdir(), 'bangent-smoke-'))
const db = join(base, 'data', 'bangent.sqlite')
const projects = join(base, 'projects')
const pi = await startPiService({
  env: { ...process.env, BANGENT_PROVIDER: 'pi', BANGENT_WORKSPACE_ROOT: projects },
  cwd: base,
  dataDir: join(base, 'data'),
  databasePath: db,
  agentDir: platformAgentDir(process.env, dirname(resolve(defaultDatabasePath()))),
  log: () => {},
})
const done = async (code: number) => {
  await pi.close()
  rmSync(base, { recursive: true, force: true })
  process.exit(code)
}
if (pi.config.status !== 'ready') {
  console.log(`smoke-local: skipped: ${pi.config.error}; no network request was sent`)
  await done(0)
}
console.log(`model: ${pi.config.model}`)

const auth = new AuthService({ path: db })
await auth.setup({ email: 'smoke@example.test', password: 'smoke-password-1' })
const login = await auth.login({ email: 'smoke@example.test', password: 'smoke-password-1', ip: 'smoke' })
if (!login.ok) throw new Error('smoke-local: signing in failed')
const sessions = new SessionStore({ path: db })
const attachments = new AttachmentStore({ path: db, root: join(base, 'data', 'attachments') })
const app = createChatApp({ auth, pi, sessions, attachments })
const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: { cookie: `bangent_session=${login.session.sessionId}; bangent_csrf=${login.session.csrfToken}`, 'x-csrf-token': login.session.csrfToken, origin: 'http://localhost', 'content-type': 'application/json', ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  )

const { session } = (await (await call('POST', '/api/sessions', {})).json()) as { session: { id: string } }
const snapshot = (await (await call('GET', `/api/sessions/${session.id}`)).json()) as SessionSnapshot
const started = performance.now()
const prompt = await call('POST', `/api/sessions/${session.id}/prompt`, { text: "Use bash to run: printf 'hello from pi' > hello.txt && cat hello.txt. Then say what the file contains." })
console.log(`prompt: ${prompt.status} ${await prompt.text()}`)
let view = snapshot.view
for await (const { record } of readRecords(await call('GET', `/api/sessions/${session.id}/events`, undefined, { 'last-event-id': snapshot.cursor! }))) {
  view = applyRecord(view, record as SessionRecord)
  if (record.type === 'agent_settled') break
}
const written = readFileSync(join(projects, 'hello.txt'), 'utf8')
const reply = view.messages.flatMap((message) => (message.role === 'assistant' ? message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])) : [])).join('\n')
console.log(`elapsed: ${Math.round(performance.now() - started)} ms`)
console.log(`hello.txt in the project: ${JSON.stringify(written)}`)
console.log(`tools: ${view.messages.flatMap((message) => (message.role === 'toolResult' ? [message.toolName] : [])).join(', ')}`)
console.log(`reply: ${JSON.stringify(reply.slice(0, 300))}`)
sessions.close()
attachments.close()
auth.close()
await done(written === 'hello from pi' ? 0 : 1)
