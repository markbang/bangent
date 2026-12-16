import type { FirstMemoryFrame, PromptAnswer } from '@bangent/protocol'
import type { FirstMemory } from '../pi/first-memory'
import type { ProjectBrief } from '../projects/project-brief'

type Check = (page: string, challenge: string, confirm: boolean) => boolean

/** Only the original page can finish a challenge. No receipt or content is addressable. */
export function memoryResponses() {
  const checks = new Map<string, Check>()
  return {
    check(id: string, page: string, challenge: string, confirm: boolean) {return checks.get(id)?.(page, challenge, confirm)},
    open(id: string, answer: PromptAnswer, first: FirstMemory | undefined, project: ProjectBrief | undefined, owner: string, visibility: AbortSignal | undefined, signal: AbortSignal, page?: string) {
      let cancel: () => void
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (frame: FirstMemoryFrame) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`))
          send(answer)
          if (!visibility || visibility.aborted || signal.aborted || !first?.started || project?.owner !== owner) {
            send({ status: 'unavailable' })
            controller.close()
            return
          }
          let closed = false
          let check: Check | undefined
          const dispose = () => {
            closed = true
            clearInterval(timer)
            if (checks.get(id) === check) {checks.delete(id)}
            signal.removeEventListener('abort', close)
            visibility?.removeEventListener('abort', close)
          }
          const close = () => {
            if (closed) {return}
            dispose()
            controller.close()
          }
          cancel = dispose
          signal.addEventListener('abort', close, { once: true })
          visibility.addEventListener('abort', close, { once: true })
          let sources: Array<string> = []
          let expires = Infinity
          const valid = () => {
            try {
              return !closed && !visibility.aborted && !signal.aborted && Date.now() < expires && project.privateChat(id) && sources.every(source => project.privateChat(source))
            } catch {return false}
          }
          const timer = setInterval(() => {
            if (!valid() || (controller.desiredSize ?? 0) <= 0) {close(); return}
            send({ heartbeat: true })
          }, 2000)
          void first.take().then(capture => {
            if (closed) {return}
            sources = capture.sources
            expires = capture.expires
            if (!valid() || capture.result.status === 'unavailable' || checks.has(id)) {
              send({ status: 'unavailable' })
              close()
              return
            }
            send(capture.result)
            let pending: string | undefined
            check = (origin, challenge, confirm) => {
              if (page !== origin) {return false}
              if (!valid()) {close(); return false}
              if (confirm) {
                if (pending !== challenge) {return false}
                pending = undefined
              } else {
                pending = challenge
                send({ check: challenge })
              }
              return true
            }
            checks.set(id, check)
          })
        },
        cancel() {cancel()},
      })
      return new Response(body, { headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'private, no-store, no-transform',
        'x-accel-buffering': 'no',
      } })
    },
  }
}
