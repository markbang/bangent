import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { type PiAssistantMessage, type SandboxProvider, SandboxRunError, type SandboxRunInput } from '../chat/types'
import type { Runtime } from '../runtime'
import type { PiProvider } from './host'
import { lastUserText } from './sandbox-provider'
import { type PiSession, type PiSessionStore, startPiSession } from './session'

/** A chat session id that can also name its workspace: the Workspace's id pattern. Session ids from `SessionStore` match it. */
const chatIdPattern = /^[a-z0-9-]{1,63}$/
/** An account id from `AuthService`, used as the directory that holds the account's workspaces. */
const userIdPattern = /^user-[a-z0-9-]{1,63}$/

export interface SessionPiProviderOptions {
  runtime: Runtime
  sessions: PiSessionStore
  /**
   * One directory per chat session, `<workspaceRoot>/<account id>/<chat session id>`, created on its first run. A workspace made
   * before accounts existed stays at `<workspaceRoot>/<chat session id>`, where its checkpoints are bound.
   */
  workspaceRoot: string
  /** Pi's private state per chat session, `<stateRoot>/<chat session id>`. Outside every workspace. */
  stateRoot: string
  provider: PiProvider
  /** How long `stop` waits for Pi to acknowledge an abort, and then for Pi to exit, before it kills the process group. */
  stopTimeoutMs?: number
  /** Each run's outcome: Pi's own error text (secrets redacted) for a run that failed, `undefined` for one that answered. Not called for a stopped run. */
  onOutcome?: (error: string | undefined) => void
}

export interface SessionPiProvider extends SandboxProvider {
  workspaceOf(chatId: string, userId?: string): string
  /** The chat session's running Pi host, if one is up. */
  session(chatId: string): Promise<PiSession | undefined>
  /** Stops every Pi host; the provider can still start new ones. */
  close(): Promise<void>
}

type Live = { chatId: string; session: PiSession }

/**
 * Pi per chat session: each session has its own workspace directory, its own Pi host (started on first use, resumed from the
 * stored Pi session after a restart) and runs one prompt at a time.
 */
export function createSessionPiProvider({ runtime, sessions, workspaceRoot, stateRoot, provider, stopTimeoutMs = 5_000, onOutcome = () => {} }: SessionPiProviderOptions): SessionPiProvider {
  const root = resolve(workspaceRoot)
  const hosts = new Map<string, Promise<PiSession>>()
  const live = new Map<string, Live>()
  const stopping = new Set<string>()
  const secrets = Object.entries(provider.env ?? {}).flatMap(([name, value]) => (/KEY|TOKEN|SECRET/.test(name) && value.length >= 8 ? [value] : []))
  const redact = (text: string) => secrets.reduce((out, secret) => out.split(secret).join('[redacted]'), text)

  const workspaceOf = (chatId: string, userId?: string) => {
    if (!chatIdPattern.test(chatId)) throw new Error(`chat session id ${JSON.stringify(chatId)} must match ${chatIdPattern.source} to name a workspace`)
    const legacy = join(root, chatId)
    if (userId === undefined) return legacy
    if (!userIdPattern.test(userId)) throw new Error(`account id ${JSON.stringify(userId)} must match ${userIdPattern.source} to name a workspace directory`)
    const owned = join(root, userId, chatId)
    return !existsSync(owned) && existsSync(legacy) ? legacy : owned
  }

  function hostFor(chatId: string, userId: string | undefined): Promise<PiSession> {
    const existing = hosts.get(chatId)
    if (existing) return existing
    const projectRoot = workspaceOf(chatId, userId)
    mkdirSync(projectRoot, { recursive: true })
    const started = startPiSession(sessions, chatId, {
      runtime,
      workspace: chatId,
      projectRoot,
      holder: chatId,
      ...(userId !== undefined && { owner: userId }),
      stateDir: join(stateRoot, chatId),
      provider,
    })
    hosts.set(chatId, started)
    const forget = () => {
      if (hosts.get(chatId) === started) hosts.delete(chatId)
    }
    started.then((session) => session.host.run.exit.then(forget, forget), forget)
    return started
  }

  async function end(chatId: string): Promise<void> {
    const started = hosts.get(chatId)
    if (!started) return
    hosts.delete(chatId)
    const session = await started.catch(() => undefined)
    await session?.host.close({ timeoutMs: stopTimeoutMs })
  }

  return {
    workspaceOf,
    async *run(input: SandboxRunInput) {
      if (input.chatId === undefined) throw new SandboxRunError('a Pi run needs the chat session id as the request "id"')
      const chatId = input.chatId
      let failure: string | undefined
      let stopped = false
      try {
        let session = await hostFor(chatId, input.userId)
        if (session.host.rpc.closed) {
          await end(chatId)
          session = await hostFor(chatId, input.userId)
        }
        live.set(input.runId, { chatId, session })
        for await (const event of session.host.rpc.prompt(lastUserText(input))) {
          if (event.type === 'message_end' && event.message.role === 'assistant') {
            const message = event.message as PiAssistantMessage
            if (message.stopReason === 'error') failure = redact(message.errorMessage ?? 'the model returned an error')
          }
          yield event
        }
      } catch (error) {
        failure = redact(`Pi failed: ${error instanceof Error ? error.message : String(error)}`)
        if (!stopping.has(input.runId)) onOutcome(failure)
        throw new SandboxRunError(failure)
      } finally {
        live.delete(input.runId)
        stopped = stopping.delete(input.runId)
      }
      if (!stopped) onOutcome(failure)
    },
    respond({ runId, requestId, confirmed }) {
      return live.get(runId)?.session.host.respond(requestId, confirmed) ?? false
    },
    async stop(runId) {
      const run = live.get(runId)
      if (!run) return false
      stopping.add(runId)
      const { rpc } = run.session.host
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, stopTimeoutMs)))
      await Promise.race([rpc.abort().catch(() => {}), late])
      clearTimeout(timer)
      await end(run.chatId)
      return true
    },
    async session(chatId) {
      return hosts.get(chatId)?.catch(() => undefined)
    },
    async close() {
      await Promise.all([...hosts.keys()].map(end))
    },
  }
}
