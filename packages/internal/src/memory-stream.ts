import type { FirstMemoryFrame, FirstMemoryResult, MemoryCheck, PromptAnswer } from '@bangent/protocol'

type FirstMemory = {
  started: boolean
  take(): Promise<{ result: FirstMemoryResult; sources: Array<string>; expires: number; revision?: number }>
}
type ProjectBrief = {
  owner: string; cwd: string
  privateChat(id: string): boolean
  privateChatTitle(id: string): string | undefined
}
type ProjectMemory = {
  visibility(owner: string, project: string): AbortSignal
  forget(owner: string, project: string, source: string | undefined, review: { revision: number; reader: string; started: number }): number | undefined
}

type Check = (page: string, proof: MemoryCheck) => boolean
type Pending = { challenge: string; commit?: string; source?: string }

/** Only the original page can finish a challenge. No receipt or content is addressable. */
export function memoryResponses(memory: ProjectMemory | undefined, titleOf: (text: string) => string | undefined) {
  const checks = new Map<string, Check>()
  return {
    check(id: string, page: string, proof: MemoryCheck) {return checks.get(id)?.(page, proof)},
    open(id: string, answer: PromptAnswer, first: FirstMemory | undefined, project: ProjectBrief | undefined, owner: string, visibility: AbortSignal | undefined, signal: AbortSignal, page?: string) {
      let cancel: () => void
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (frame: FirstMemoryFrame) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`))
          send(answer)
          if (!memory || !visibility || visibility.aborted || signal.aborted || !first?.started || project?.owner !== owner) {
            send({ status: 'unavailable' })
            controller.close()
            return
          }
          let lifetime = visibility
          let closed = false
          let check: Check | undefined
          const dispose = () => {
            closed = true
            clearInterval(timer)
            if (checks.get(id) === check) {checks.delete(id)}
            signal.removeEventListener('abort', close)
            lifetime.removeEventListener('abort', close)
          }
          const close = () => {
            if (closed) {return}
            dispose()
            controller.close()
          }
          cancel = dispose
          signal.addEventListener('abort', close, { once: true })
          lifetime.addEventListener('abort', close, { once: true })
          let sources: Array<string> = []
          let expires = Infinity
          const valid = () => {
            try {
              return !closed && !lifetime.aborted && !signal.aborted && Date.now() < expires && project.privateChat(id) && sources.every(source => project.privateChat(source))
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
            const offered = new Map<string, string>()
            if (capture.result.status === 'available') {
              const value = capture.result.memory
              for (const item of [...value.pending, ...value.matches]) {
                const source = sources.find(key => item.source === `/s/${encodeURIComponent(key)}`)
                const title = source && project.privateChatTitle(source)
                if (!source || title === undefined) {close(); return}
                offered.set(item.source, source)
                const safe = titleOf(title)
                if (safe) {item.title = safe}
              }
              value.canForget = true
            }
            send(capture.result)
            const started = Date.now()
            let opened = false
            let revision = capture.revision
            let pending: Pending | undefined
            check = (origin, proof) => {
              if (page !== origin) {return false}
              if (!valid()) {close(); return false}
              if ('check' in proof) {
                const { change, check: challenge } = proof
                if (!change) {
                  pending = { challenge }
                  send({ check: challenge })
                  return true
                }
                if (!opened || pending || !sources.length || revision === undefined) {return false}
                const source = change.action === 'forget' ? offered.get(change.source) : undefined
                if (change.action === 'forget' && !source) {return false}
                const commit = crypto.randomUUID()
                pending = { challenge, source, commit }
                send({ check: challenge, commit, remaining: !!source && sources.length > 1 })
                return true
              }
              if (!pending || pending.challenge !== proof.confirm || pending.commit !== proof.commit) {return false}
              const { source, commit } = pending
              pending = undefined
              if (!commit) {opened = true; return true}
              if (revision === undefined) {return false}
              // Revoke all other captures (even in-flight ones); only this page keeps its reduced snapshot.
              lifetime.removeEventListener('abort', close)
              try {
                revision = memory.forget(owner, project.cwd, source, { revision, reader: id, started })
                if (revision === undefined) {close(); return false}
                sources = source ? sources.filter(key => key !== source) : []
                if (source) {offered.delete(`/s/${encodeURIComponent(source)}`)} else {offered.clear()}
                lifetime = memory.visibility(owner, project.cwd)
                lifetime.addEventListener('abort', close, { once: true })
                return true
              } catch {close(); return false}
            }
            checks.set(id, check)
          }).catch(close)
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
