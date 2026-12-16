import type { FirstMemoryFrame, PromptAnswer } from '@bangent/protocol'
import type { FirstMemory } from '../pi/first-memory'
import type { ProjectBrief } from '../projects/project-brief'

/** Checks can only acknowledge a fresh challenge on the original POST. No receipt or content is addressable. */
export function memoryResponses() {
  const checks = new Map<string, (check: string) => void>()
  return {
    check(id: string, check: string) {checks.get(id)?.(check)},
    open(id: string, answer: PromptAnswer, first: FirstMemory | undefined, project: ProjectBrief | undefined, owner: string, visibility: AbortSignal | undefined, signal: AbortSignal) {
      let cancel: () => void
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (frame: FirstMemoryFrame) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`))
          let closed = false
          let timer: ReturnType<typeof setInterval> | undefined
          let check: ((value: string) => void) | undefined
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
          const unavailable = () => {
            if (!closed) {send({ status: 'unavailable' }); close()}
          }
          send(answer)
          if (!visibility || visibility.aborted || signal.aborted || !first?.started || project?.owner !== owner) {unavailable(); return}
          signal.addEventListener('abort', close, { once: true })
          visibility.addEventListener('abort', close, { once: true })
          void first.take().then(({ result, sources, expires }) => {
            if (closed) {return}
            const valid = () => {
              try {
                return !visibility.aborted && !signal.aborted && Date.now() < expires && project.privateChat(id) && sources.every(source => project.privateChat(source))
              } catch {return false}
            }
            if (!valid() || result.status === 'unavailable' || checks.has(id)) {unavailable(); return}
            send(result)
            check = value => {
              if (valid()) {send({ check: value })} else {close()}
            }
            checks.set(id, check)
            timer = setInterval(() => {
              if (!valid() || (controller.desiredSize ?? 0) <= 0) {close(); return}
              send({ heartbeat: true })
            }, 2000)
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
