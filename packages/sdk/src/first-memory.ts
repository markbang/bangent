import type { FirstMemoryFrame, FirstMemoryResult } from '@bangent/protocol'

/** Keep only on the starting page. Each open requires proof on the still-live submission stream. */
export type MemoryView = { open(): Promise<FirstMemoryResult> }
export type MemoryPage = { project: string; signal: AbortSignal; update(view: MemoryView | undefined): void }

export async function observeMemory(
  frames: AsyncGenerator<{ record: FirstMemoryFrame }>, page: MemoryPage, reader: AbortController,
  check: (challenge: string) => Promise<Response>,
) {
  const unavailable = { status: 'unavailable' } as const
  let result: FirstMemoryResult | undefined
  let pending: { challenge: string; finish: (value: FirstMemoryResult) => void } | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let silence: ReturnType<typeof setTimeout> | undefined
  const close = () => {
    if (reader.signal.aborted) {return}
    reader.abort()
    page.signal.removeEventListener('abort', close)
    clearTimeout(timeout)
    clearTimeout(silence)
    result = undefined
    pending?.finish(unavailable)
    pending = undefined
    page.update(undefined)
  }
  const listen = () => {
    clearTimeout(silence)
    silence = setTimeout(close, 6000)
  }
  const view: MemoryView = {
    open() {
      if (!result || reader.signal.aborted) {return Promise.resolve(unavailable)}
      pending?.finish(unavailable)
      clearTimeout(timeout)
      const challenge = crypto.randomUUID()
      return new Promise(resolve => {
        pending = { challenge, finish: resolve }
        timeout = setTimeout(close, 6000)
        void check(challenge).catch(close)
      })
    },
  }
  if (page.signal.aborted) {close(); return}
  page.signal.addEventListener('abort', close, { once: true })
  listen()
  try {
    for await (const { record } of frames) {
      if (reader.signal.aborted) {return}
      listen()
      if ('status' in record) {
        if (result || record.status === 'unavailable') {return}
        result = record
        page.update(view)
      } else if ('check' in record && result && pending?.challenge === record.check) {
        clearTimeout(timeout)
        pending.finish(result)
        pending = undefined
      }
    }
  } finally {
    close()
  }
}
