import type { ModelRef } from '@bangent/protocol'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { type ApprovalAnswer, type LayerChange, type PiAssistantMessage, type PiEvent, type SandboxProvider, SandboxRunError, type SandboxRunInput } from '../chat/types'
import type { Layer, Layers } from '../layer'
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
   * The main folder. One directory per chat session, `<workspaceRoot>/<account id>/<chat session id>`, created on its first run. A
   * workspace made before accounts existed stays at `<workspaceRoot>/<chat session id>`, where its checkpoints are bound.
   */
  workspaceRoot: string
  /** The folder the runtime recorded for a chat session's workspace, if it has one; it wins over every other rule. */
  recordedRoot?: (chatId: string) => string | undefined
  /** With layers, a new chat session runs on its own layer over `workspaceRoot` instead of a folder of its own (ADR 0010). */
  layers?: Layers
  /** Skill directories a Pi in a chat's own folder loads besides its own discovery (`--skill`), such as the main folder's `.agents/skills`. */
  skills?: () => readonly string[]
  /** Pi's private state per chat session, `<stateRoot>/<chat session id>`. Outside every workspace. */
  stateRoot: string
  /** Pi's agent directory, shared by every chat session. */
  agentDir: string
  provider: PiProvider
  /**
   * The state of Pi's configuration files. A chat session whose idle host started on another state gets a new host before its
   * next prompt, resuming its Pi session: a running Pi does not reread its files. Default: never changes.
   */
  version?: () => string
  /** Values to redact from Pi's error text besides the provider's own key variables, such as the literal keys in `models.json`. */
  secrets?: () => readonly string[]
  /** How long `stop` waits for Pi to acknowledge an abort, and then for Pi to exit, before it kills the process group. */
  stopTimeoutMs?: number
  /** Each run's outcome: Pi's own error text (secrets redacted) for a run that failed, `undefined` for one that answered. Not called for a stopped run. */
  onOutcome?: (error: string | undefined) => void
}

export interface SessionPiProvider extends SandboxProvider {
  run(input: SandboxRunInput, selected?: ModelRef): AsyncIterable<PiEvent>
  respond(answer: ApprovalAnswer): boolean
  stop(runId: string): Promise<boolean>
  workspaceOf(chatId: string, userId?: string): string
  changes(chatId: string, userId?: string): Promise<LayerChange[]>
  apply(chatId: string, userId: string | undefined, request: { paths?: string[]; overwrite?: boolean }): Promise<LayerChange[]>
  discard(chatId: string, userId: string | undefined, request: { paths?: string[] }): Promise<LayerChange[]>
  /** The chat session's running Pi host, if one is up. */
  session(chatId: string): Promise<PiSession | undefined>
  /** Stops every Pi host; the provider can still start new ones. */
  close(): Promise<void>
}

type Live = { chatId: string; session: PiSession }

type Host = { started: Promise<PiSession>; version: string }

/** Where a chat session runs: its layer's root, or its own folder. */
type Place = { root: string; layer?: Layer }

/** A chat session's changes cannot be listed, applied or discarded: it has none, or it is busy. */
export class LayerRequestError extends Error {
  constructor(
    readonly status: 404 | 409,
    readonly code: 'no-layer' | 'chat-running',
    message: string,
  ) {
    super(message)
  }
}

/**
 * Pi per chat session: each session has its own workspace directory, its own Pi host (started on first use, resumed from the
 * stored Pi session after a restart) and runs one prompt at a time.
 */
export function createSessionPiProvider({
  runtime,
  sessions,
  workspaceRoot,
  stateRoot,
  agentDir,
  provider,
  recordedRoot = () => undefined,
  layers,
  skills = () => [],
  version = () => '',
  secrets = () => [],
  stopTimeoutMs = 5_000,
  onOutcome = () => {},
}: SessionPiProviderOptions): SessionPiProvider {
  const root = resolve(workspaceRoot)
  const hosts = new Map<string, Host>()
  const live = new Map<string, Live>()
  const stopping = new Set<string>()
  const providerSecrets = Object.entries(provider.env ?? {}).flatMap(([name, value]) => (/KEY|TOKEN|SECRET/.test(name) && value.length >= 8 ? [value] : []))
  const redact = (text: string) => [...providerSecrets, ...secrets()].reduce((out, secret) => out.split(secret).join('[redacted]'), text)

  /**
   * The root the runtime recorded for the chat session; else, with layers, its layer, unless it has a folder from before them;
   * else its own folder, or the one it had before accounts existed.
   */
  const placeOf = (chatId: string, userId?: string): Place => {
    if (!chatIdPattern.test(chatId)) throw new Error(`chat session id ${JSON.stringify(chatId)} must match ${chatIdPattern.source} to name a workspace`)
    const onLayer = (): Place => ({ root: layers!.of(chatId).root, layer: layers!.of(chatId) })
    const recorded = recordedRoot(chatId)
    if (recorded !== undefined) return layers?.chatOf(recorded) === chatId ? onLayer() : { root: recorded }
    if (userId !== undefined && !userIdPattern.test(userId)) throw new Error(`account id ${JSON.stringify(userId)} must match ${userIdPattern.source} to name a workspace directory`)
    const legacy = join(root, chatId)
    const owned = userId === undefined ? undefined : join(root, userId, chatId)
    if (layers) return owned !== undefined && existsSync(owned) ? { root: owned } : existsSync(legacy) ? { root: legacy } : onLayer()
    if (owned === undefined) return { root: legacy }
    return { root: !existsSync(owned) && existsSync(legacy) ? legacy : owned }
  }

  /** The chat session's own files: its layer's changes, or its folder. */
  const workspaceOf = (chatId: string, userId?: string) => {
    const place = placeOf(chatId, userId)
    return place.layer?.upper ?? place.root
  }

  function hostFor(chatId: string, userId: string | undefined): Promise<PiSession> {
    const existing = hosts.get(chatId)
    if (existing) return existing.started
    const { root: projectRoot, layer } = placeOf(chatId, userId)
    if (layer) layer.ensure()
    else mkdirSync(projectRoot, { recursive: true })
    const host: Host = {
      version: version(),
      started: startPiSession(sessions, chatId, {
        runtime,
        workspace: chatId,
        projectRoot,
        holder: chatId,
        ...(userId !== undefined && { owner: userId }),
        agentDir,
        stateDir: join(stateRoot, chatId),
        provider,
        ...(layer ? { layer } : { skills: skills() }),
      }),
    }
    hosts.set(chatId, host)
    const forget = () => {
      if (hosts.get(chatId) === host) hosts.delete(chatId)
    }
    host.started.then((session) => session.host.run.exit.then(forget, forget), forget)
    return host.started
  }

  /** Hosts being closed, by chat session: a new host waits for the old one to give the workspace's lease up. */
  const closing = new Map<string, Promise<void>>()

  async function end(chatId: string): Promise<void> {
    const host = hosts.get(chatId)
    if (!host) return closing.get(chatId)
    hosts.delete(chatId)
    const closed = host.started.then(
      (session) => session.host.close({ timeoutMs: stopTimeoutMs }).then(() => {}),
      () => {},
    )
    closing.set(chatId, closed)
    try {
      await closed
    } finally {
      if (closing.get(chatId) === closed) closing.delete(chatId)
    }
  }

  const running = (chatId: string) => [...live.values()].some((run) => run.chatId === chatId)

  /** A host started on other configuration files than the current ones, with no prompt running on it. */
  const stale = (chatId: string) => {
    const host = hosts.get(chatId)
    return host !== undefined && host.version !== version() && !running(chatId)
  }

  /** Chat sessions whose layer an apply or a discard is changing; no prompt starts on them meanwhile. */
  const changing = new Set<string>()

  function layerOf(chatId: string, userId: string | undefined): Layer {
    const { layer } = placeOf(chatId, userId)
    if (!layer) throw new LayerRequestError(404, 'no-layer', `chat session ${chatId} has a folder of its own, not a layer over the main folder`)
    return layer
  }

  async function changeLayer(chatId: string, userId: string | undefined, change: (layer: Layer) => LayerChange[] | Promise<LayerChange[]>): Promise<LayerChange[]> {
    const layer = layerOf(chatId, userId)
    if (running(chatId) || changing.has(chatId)) throw new LayerRequestError(409, 'chat-running', `chat session ${chatId} is answering; change its files once it is done`)
    changing.add(chatId)
    try {
      if (!existsSync(layer.upper)) return []
      return await change(layer)
    } finally {
      changing.delete(chatId)
    }
  }

  return {
    workspaceOf,
    async changes(chatId, userId) {
      const { layer } = placeOf(chatId, userId)
      return layer && existsSync(layer.upper) ? layer.changes() : []
    },
    apply: (chatId, userId, { paths, overwrite }) => changeLayer(chatId, userId, (layer) => layer.apply(paths, { overwrite: overwrite === true })),
    discard: (chatId, userId, { paths }) => changeLayer(chatId, userId, (layer) => layer.discard(paths)),
    async *run(input, selected) {
      if (input.chatId === undefined) throw new SandboxRunError('a Pi run needs the chat session id as the request "id"')
      const chatId = input.chatId
      if (changing.has(chatId)) throw new SandboxRunError("this chat's changes are being applied or discarded; send again once that is done")
      let failure: string | undefined
      let stopped = false
      try {
        if (stale(chatId)) await end(chatId)
        await closing.get(chatId)
        let session = await hostFor(chatId, input.userId)
        if (session.host.rpc.closed) {
          await end(chatId)
          session = await hostFor(chatId, input.userId)
        }
        live.set(input.runId, { chatId, session })
        for await (const event of session.host.rpc.prompt(lastUserText(input), selected)) {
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
      return hosts.get(chatId)?.started.catch(() => undefined)
    },
    async close() {
      await Promise.all([...[...hosts.keys()].map(end), ...closing.values()])
    },
  }
}
