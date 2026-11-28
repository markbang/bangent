import { join } from 'node:path'
import type { UIMessageChunk } from 'ai'
import { createChatApp } from '../../server/app'
import { AuthService } from '../../server/auth/auth'
import { RunStore } from '../../server/chat/run-store'
import { type LocalProvider, startLocalProvider } from '../../server/local/provider'
import type { PiProvider } from '../../server/pi'
import type { BridgeAuditEntry } from '../../server/runtime'
import { SessionStore } from '../../server/sessions/session-store'
import { OwnerSettingsStore } from '../../server/settings/owner-store'
import { ownerEmail, ownerPassword, signedIn } from '../auth/helpers'

export type Chunks = { status: number; headers: Record<string, string>; chunks: UIMessageChunk[] }

/**
 * A server process's worth of state on one base directory: data, database and workspace root survive `close()`. The first
 * boot sets up the owner account; every boot signs in as it, and `app` answers as the owner's browser.
 */
export async function boot(base: string, { env = {}, pi, cwd = base, home = join(base, 'home') }: { env?: Record<string, string>; pi?: PiProvider | ((selected: PiProvider) => PiProvider); cwd?: string; home?: string } = {}) {
  const db = join(base, 'data', 'bangent.sqlite')
  const logs: string[] = []
  const audit: BridgeAuditEntry[] = []
  const settingsStore = new OwnerSettingsStore({ path: db, legacyPath: join(base, 'data', 'settings.json') })
  const local: LocalProvider = await startLocalProvider({
    env: { BANGENT_WORKSPACE_ROOT: join(base, 'workspaces'), ...env },
    cwd,
    home,
    dataDir: join(base, 'data'),
    databasePath: db,
    settingsSource: () => settingsStore,
    ...(pi && { pi }),
    onAudit: (entry) => audit.push(entry),
    log: (line) => logs.push(line),
  })
  const auth = new AuthService({ path: db, onOwnerCreated: (database, userId) => settingsStore.claim(database, userId) })
  const token = auth.rotateSetupToken()
  if (token !== undefined) await auth.setup({ token, email: ownerEmail, password: ownerPassword, ip: 'test' })
  const login = await auth.login({ email: ownerEmail, password: ownerPassword, ip: 'test' })
  if (!login.ok) throw new Error(`boot: signing in failed (${login.reason})`)
  const ownerId = login.session.user.id
  const store = new RunStore({ path: db })
  const sessionStore = new SessionStore({ path: db })
  const sessions = sessionStore.forOwner(ownerId)
  const api = createChatApp({ auth, provider: local.provider, config: local.config, settings: local.settings, store, sessions: sessionStore })
  const app = signedIn(api, login.session)
  /** A chat session's workspace directory: under the owner's directory of the workspace root. */
  const workspace = (chatId: string) => join(base, 'workspaces', ownerId, chatId)
  const post = (path: string, body: unknown) =>
    app.fetch(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  const chat = (chatId: string, text: string) => post('/api/chat', { id: chatId, messages: [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] }] })
  let closed = false
  return {
    local,
    app,
    api,
    auth,
    ownerId,
    workspace,
    store,
    sessions,
    logs,
    audit,
    post,
    chat,
    async close() {
      if (closed) return
      closed = true
      await local.close()
      store.close()
      sessionStore.close()
      auth.close()
      settingsStore.close()
    },
  }
}

export type Booted = Awaited<ReturnType<typeof boot>>

/** Reads an SSE response's UIMessage chunks to its end; `onChunk` may act mid-stream and return true to stop reading (the stream is then cancelled). */
export async function readChunks(response: Response, onChunk: (chunk: UIMessageChunk, seen: UIMessageChunk[]) => unknown = () => false): Promise<Chunks> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const chunks: UIMessageChunk[] = []
  let buffer = ''
  try {
    for (;;) {
      let at: number
      while ((at = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        const data = frame.split('\n').find((line) => line.startsWith('data: '))
        if (!data) continue
        const chunk = JSON.parse(data.slice('data: '.length)) as UIMessageChunk
        chunks.push(chunk)
        if ((await onChunk(chunk, chunks)) === true) return result()
      }
      const { value, done } = await reader.read()
      if (done) return result()
      buffer += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  function result(): Chunks {
    return { status: response.status, headers: Object.fromEntries(response.headers), chunks }
  }
}

export const textOfChunks = (chunks: UIMessageChunk[]) => chunks.flatMap((c) => (c.type === 'text-delta' ? [c.delta] : [])).join('')

/** Chunk types in order, with consecutive repeats folded into `type×n`. */
export function chunkTypes(chunks: UIMessageChunk[]): string[] {
  const out: string[] = []
  let last = ''
  let count = 0
  for (const { type } of [...chunks, { type: '' }]) {
    if (type === last) {
      count++
      continue
    }
    if (last !== '') out.push(count > 1 ? `${last}×${count}` : last)
    last = type
    count = 1
  }
  return out
}
