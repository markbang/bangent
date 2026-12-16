import type { FirstMemoryFrame, FirstMemoryResult, PromptAnswer } from '@bangent/protocol'

/** Keep only on the starting page. Each open requires proof on the still-live submission stream. */
export type MemoryView = { open(): Promise<FirstMemoryResult> }
export type MemoryPage = { project: string; signal: AbortSignal; update(view: MemoryView | undefined): void }

type Frames = AsyncGenerator<{ record: FirstMemoryFrame }>
const silenceMs = 6000

/** The server has answered the POST, but its first frame may never arrive. Do not wait on stream cancellation. */
export async function submissionAnswer(frames: Frames, page: MemoryPage, reader: AbortController): Promise<PromptAnswer | undefined> {
  const stop = AbortSignal.any([page.signal, AbortSignal.timeout(silenceMs)])
  const stopped = new Promise<void>(resolve => {
    if (stop.aborted) {resolve()} else {stop.addEventListener('abort', () => resolve(), { once: true })}
  })
  try {
    const first = await Promise.race([frames.next(), stopped])
    if (first && !first.done && 'disposition' in first.value.record) {return first.value.record}
    if (!first) {page.update(undefined)}
    if (page.signal.aborted) {reader.abort(); return}
    throw new Error('The prompt stream ended without a submission answer.')
  } catch (error) {
    reader.abort()
    throw error
  }
}

export async function observeMemory(
  frames: Frames, page: MemoryPage, reader: AbortController,
  check: (body: { check: string } | { confirm: string }) => Promise<void>,
) {
  const unavailable = { status: 'unavailable' } as const
  let result: FirstMemoryResult | undefined
  let pending: { challenge: string; sent: Promise<void>; finish: (value: FirstMemoryResult) => void } | undefined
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
    silence = setTimeout(close, silenceMs)
  }
  // An in-flight echo proves only past visibility. Revalidate after receipt while still reading EOF and revocations.
  const confirm = async (challenge: string) => {
    if (!pending || challenge !== pending.challenge) {return}
    await pending.sent
    if (pending?.challenge !== challenge) {return}
    await check({ confirm: challenge })
    if (pending?.challenge !== challenge || !result || reader.signal.aborted) {return}
    clearTimeout(timeout)
    pending.finish(result)
    pending = undefined
  }
  const view: MemoryView = {
    open() {
      if (!result || reader.signal.aborted) {return Promise.resolve(unavailable)}
      pending?.finish(unavailable)
      clearTimeout(timeout)
      const challenge = crypto.randomUUID()
      return new Promise(resolve => {
        pending = { challenge, sent: check({ check: challenge }).catch(close), finish: resolve }
        timeout = setTimeout(close, silenceMs)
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
      } else if ('check' in record && result) {
        void confirm(record.check).catch(close)
      } else if (!('heartbeat' in record) || record.heartbeat !== true) {return}
    }
  } finally {
    close()
  }
}
