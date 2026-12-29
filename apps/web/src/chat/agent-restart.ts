import { ApiError } from '@bangent/sdk'
import type { SessionListEvent } from '@bangent/sdk'
import { readAborted } from '../api-fetch'

export const agentRetryMs = 1000

/** Whether an API error means the agent process is temporarily restarting (`503 pi-unavailable`). */
export function isAgentRestarting(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && error.code === 'pi-unavailable'
}

export type RestartChannels = {
  watch: boolean
  list: boolean
  archived: boolean
}

export const initialRestartChannels: RestartChannels = {
  watch: false,
  list: false,
  archived: false,
}

export function setRestartChannel(
  channels: RestartChannels,
  channel: keyof RestartChannels,
  restarting: boolean,
): RestartChannels {
  if (channels[channel] === restarting) {return channels}
  return { ...channels, [channel]: restarting }
}

export function anyChannelRestarting(channels: RestartChannels): boolean {
  return channels.watch || channels.list || channels.archived
}

export type RestartableSessionLoad =
  | { status: 'loading'; restarting?: boolean }
  | { status: 'missing' }
  | { status: 'ready'; restarting: boolean }

/** True when either the active session stream or the session rail is waiting for an agent restart to finish. */
export function isChatAgentRestarting(
  sessionId: string | undefined,
  load: RestartableSessionLoad,
  listRestarting: boolean,
): boolean {
  const sessionRestarting = sessionId !== undefined
    && (load.status === 'ready' ? load.restarting : load.status === 'loading' && load.restarting === true)
  return sessionRestarting || listRestarting
}

export type RetryWaiter = {
  wait: (ms: number) => Promise<boolean>
  wake: () => void
}

/** Abortable delay helper whose current wait can be woken immediately (e.g. on visibilitychange or online). */
export function createRetryWaiter(signal: AbortSignal): RetryWaiter {
  let wakePending: (() => void) | undefined
  const wait = (ms: number): Promise<boolean> => {
    if (signal.aborted) {return Promise.resolve(false)}
    return new Promise<boolean>((resolve) => {
      let settled = false
      const done = (continued: boolean) => {
        if (settled) {return}
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        if (wakePending === onWake) {wakePending = undefined}
        resolve(continued)
      }
      const onAbort = () => done(false)
      const onWake = () => done(!signal.aborted)
      const timer = setTimeout(() => done(!signal.aborted), ms)
      wakePending = onWake
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }
  return {
    wait,
    wake: () => wakePending?.(),
  }
}

export type RetryResult<T> =
  | { ok: true; value: T }
  | { ok: false; aborted: true }
  | { ok: false; aborted: false; error: unknown }

/** Retries a read quietly while the agent reports `503 pi-unavailable`, clearing the restarting flag once it recovers. */
export async function retryWhileAgentRestarting<T>(
  load: () => Promise<T>,
  options: {
    signal: AbortSignal
    retryMs?: number
    onRestarting: (restarting: boolean) => void
    wait?: (ms: number) => Promise<boolean>
  },
): Promise<RetryResult<T>> {
  const retryMs = options.retryMs ?? agentRetryMs
  const wait = options.wait ?? createRetryWaiter(options.signal).wait
  while (!readAborted(options.signal)) {
    try {
      const value = await load()
      if (readAborted(options.signal)) {return { ok: false, aborted: true }}
      options.onRestarting(false)
      return { ok: true, value }
    } catch (error) {
      if (readAborted(options.signal)) {return { ok: false, aborted: true }}
      if (isAgentRestarting(error)) {
        options.onRestarting(true)
        const continued = await wait(retryMs)
        if (!continued || readAborted(options.signal)) {return { ok: false, aborted: true }}
        continue
      }
      options.onRestarting(false)
      return { ok: false, aborted: false, error }
    }
  }
  return { ok: false, aborted: true }
}

/** Keeps the session-list SSE stream open and reflects `503 pi-unavailable` restarts without warning spam. */
export async function watchSessionListLoop(options: {
  watch: (signal: AbortSignal) => AsyncIterable<SessionListEvent>
  signal: AbortSignal
  onReady: () => void
  onEvent: (event: Exclude<SessionListEvent, { type: 'ready' }>) => void
  onRestarting: (restarting: boolean) => void
  onError: (error: unknown) => void
  retryMs?: number
  wait?: (ms: number) => Promise<boolean>
}): Promise<void> {
  const retryMs = options.retryMs ?? agentRetryMs
  const wait = options.wait ?? createRetryWaiter(options.signal).wait
  while (!readAborted(options.signal)) {
    try {
      for await (const event of options.watch(options.signal)) {
        if (readAborted(options.signal)) {return}
        if (event.type === 'ready') {
          options.onRestarting(false)
          options.onReady()
        } else {
          options.onEvent(event)
        }
      }
    } catch (error) {
      if (readAborted(options.signal)) {return}
      if (isAgentRestarting(error)) {
        options.onRestarting(true)
      } else {
        options.onRestarting(false)
        options.onError(error)
      }
    }
    if (readAborted(options.signal)) {return}
    const continued = await wait(retryMs)
    if (!continued) {return}
  }
}
