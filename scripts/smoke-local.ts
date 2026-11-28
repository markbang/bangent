/**
 * Real-model smoke: the chat app on Pi with the server's own agent directory (`agent` in its data directory, beside `BANGENT_DB`),
 * so the model and key are what its `models.json` and `settings.json` say; the main folder's chats and the database are scratch. The model is
 * asked to write `hello.txt` with bash and read it back; the approval is answered through the HTTP endpoint. Asserts the file
 * is in the session workspace, a checkpoint exists and the approval was recorded, and prints that evidence. With no model it
 * says so and exits 0, with no network call.
 *
 *   bun scripts/smoke-local.ts
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { UIMessageChunk } from 'ai'
import { createChatApp } from '../apps/web/server/app'
import { AuthService } from '../apps/web/server/auth/auth'
import { RunStore } from '../apps/web/server/chat/run-store'
import { defaultDatabasePath } from '../apps/web/server/db/database'
import { startLocalProvider } from '../apps/web/server/local/provider'
import type { BridgeAuditEntry } from '../apps/web/server/runtime'
import { SessionStore } from '../apps/web/server/sessions/session-store'

const base = mkdtempSync(join(tmpdir(), 'bangent-smoke-'))
const db = join(base, 'data', 'bangent.sqlite')
const audit: BridgeAuditEntry[] = []
const local = await startLocalProvider({
  env: { ...process.env, BANGENT_PROVIDER: 'pi', BANGENT_WORKSPACE_ROOT: join(base, 'workspaces') },
  cwd: base,
  dataDir: join(base, 'data'),
  databasePath: db,
  agentDir: join(dirname(resolve(defaultDatabasePath())), 'agent'),
  onAudit: (entry) => audit.push(entry),
  log: () => {},
})
if (local.config.status !== 'ready') {
  console.log(`smoke-local: skipped: ${local.config.error}; no network request was sent`)
  await local.close()
  rmSync(base, { recursive: true, force: true })
  process.exit(0)
}
console.log(`model: ${local.config.model}`)
const store = new RunStore({ path: db })
const sessionStore = new SessionStore({ path: db })
const auth = new AuthService({ path: db })
const setup = await auth.setup({ token: auth.rotateSetupToken(), email: 'smoke@example.test', password: crypto.randomUUID(), ip: 'smoke' })
if (!setup.ok) throw new Error(`smoke-local: setting up the account failed (${setup.reason})`)
const sessions = sessionStore.forOwner(setup.session.user.id)
const app = createChatApp({ auth, provider: local.provider, config: local.config, store, sessions: sessionStore })
const signedIn = { origin: 'http://localhost', cookie: `bangent_session=${setup.session.sessionId}; bangent_csrf=${setup.session.csrfToken}`, 'x-csrf-token': setup.session.csrfToken }
const post = (path: string, body: unknown) =>
  app.fetch(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...signedIn }, body: JSON.stringify(body) }))

function fail(message: string): never {
  throw new Error(`smoke-local: ${message}`)
}

let exitCode = 0
try {
  const session = sessions.create()
  const prompt =
    'Use the bash tool with argv ["sh","-c","printf hello > hello.txt"] to write hello.txt, then use the bash tool with argv ["cat","hello.txt"] to read it back. Reply with exactly what cat printed.'
  const response = await post('/api/chat', { id: session.id, messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: prompt }] }] })
  const runId = response.headers.get('x-run-id') ?? fail(`POST /api/chat answered ${response.status} with no run id`)
  const workspace = response.headers.get('x-workspace') ?? fail('POST /api/chat named no workspace')
  console.log(`POST /api/chat ${response.status} run ${runId} workspace ${workspace}`)

  const chunks: UIMessageChunk[] = []
  const answers: { command: string; status: number }[] = []
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  const deadline = setTimeout(() => void post(`/api/chat/${runId}/stop`, {}), 180_000)
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let at: number
    while ((at = buffer.indexOf('\n\n')) !== -1) {
      const data = buffer.slice(0, at).split('\n').find((line) => line.startsWith('data: '))
      buffer = buffer.slice(at + 2)
      if (!data) continue
      const chunk = JSON.parse(data.slice('data: '.length)) as UIMessageChunk
      chunks.push(chunk)
      if (chunk.type === 'data-approval') {
        const { requestId, command } = chunk.data as { requestId: string; command: string }
        const answer = await post(`/api/chat/${runId}/approvals/${requestId}`, { confirmed: true })
        answers.push({ command, status: answer.status })
        console.log(`approval "${command}" -> POST approvals ${answer.status}`)
      }
      if (chunk.type === 'tool-output-available' || chunk.type === 'tool-output-error') console.log(`tool ${chunk.type}: ${JSON.stringify(chunk).slice(0, 300)}`)
      if (chunk.type === 'error') console.log(`stream error: ${chunk.errorText}`)
    }
  }
  clearTimeout(deadline)

  const text = chunks.flatMap((c) => (c.type === 'text-delta' ? [c.delta] : [])).join('')
  const finish = chunks.findLast((c) => c.type === 'finish')
  const history = await local.runtime!.workspace.history(session.id)
  const checkpoints = history.filter((h) => h.kind === 'checkpoint')
  const file = (() => {
    try {
      return readFileSync(join(workspace, 'hello.txt'), 'utf8')
    } catch {
      return undefined
    }
  })()
  console.log(`assistant text: ${JSON.stringify(text)}`)
  console.log(`finish: ${JSON.stringify(finish)}`)
  console.log(`hello.txt in ${workspace}: ${JSON.stringify(file)}`)
  console.log(`checkpoints: ${JSON.stringify(checkpoints.map((h) => [h.seq, h.reason]))}`)
  console.log(`approval audit: ${JSON.stringify(audit.map((e) => [e.event, e.detail]))}`)

  if (file !== 'hello') fail(`hello.txt holds ${JSON.stringify(file)}, not "hello"`)
  if (checkpoints.length === 0) fail('no checkpoint was taken')
  if (!answers.some((a) => a.status === 200) || !audit.some((e) => e.event === 'approved')) fail('no approval was answered and recorded')
  console.log('smoke-local: ok')
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  exitCode = 1
} finally {
  await local.close()
  store.close()
  sessionStore.close()
  auth.close()
  rmSync(base, { recursive: true, force: true })
}
process.exit(exitCode)
