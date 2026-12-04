import type { SessionListEntry, SessionListEvent } from '@bangent/protocol'
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { AgentEnv } from '../app'
import type { OwnerSessions, SessionRow } from './session-store'

type Listener = (id: string) => void

/** Only row ids are queued for slow readers; a reconnect starts from the current rows, not a replay log. */
export function sessionListStream(entry: (row: SessionRow) => SessionListEntry, heartbeatMs: number) {
  const listeners = new Map<string, Set<Listener>>()
  return {
    changed(owner: OwnerSessions, id: string) {
      listeners.get(owner.userId)?.forEach((listener) => listener(id))
    },
    open(c: Context<AgentEnv>, owner: OwnerSessions) {
      const response = streamSSE(c, async (sse) => {
        const send = (event: SessionListEvent) => sse.writeSSE({ data: JSON.stringify(event) })
        const pending = new Set<string>()
        let wake: (() => void) | undefined
        let open = true
        let heartbeat: ReturnType<typeof setInterval> | undefined
        const changed = (id: string) => {
          if (!open) {return}
          pending.add(id)
          wake?.()
        }
        const group = listeners.get(owner.userId) ?? new Set<Listener>()
        group.add(changed)
        listeners.set(owner.userId, group)
        const close = () => {
          if (!open) {return}
          open = false
          if (heartbeat !== undefined) {clearInterval(heartbeat); heartbeat = undefined}
          group.delete(changed)
          if (!group.size) {listeners.delete(owner.userId)}
          wake?.()
        }
        sse.onAbort(close)
        heartbeat = setInterval(() => {
          if (!open) {return}
          void sse.write(': ping\n\n').catch(close)
        }, heartbeatMs)
        try {
          await send({ type: 'ready' })
          while (open && !sse.aborted) {
            if (!pending.size) {
              await new Promise<void>((resolve) => { wake = resolve })
              wake = undefined
            }
            if (!open || sse.aborted) {break}
            for (const id of pending) {
              pending.delete(id)
              const row = owner.get(id)
              await send(row ? { type: 'upsert', session: entry(row) } : { type: 'remove', id })
            }
          }
        } catch {
          close()
        } finally {
          close()
        }
      })
      response.headers.set('cache-control', 'no-cache, no-transform')
      response.headers.set('x-accel-buffering', 'no')
      return response
    },
  }
}
