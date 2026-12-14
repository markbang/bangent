import type { SessionListEntry } from '@bangent/sdk'

export function sessionStatus(session: SessionListEntry) {
  if (session.waiting) {return 'waiting'}
  return session.result?.outcome ?? (session.running ? 'running' : undefined)
}

export function observeResultEnd(root: HTMLElement, read: () => void) {
  const end = root.querySelector('[data-result-end]')
  if (!end) {return}
  const observer = new IntersectionObserver((entries) => {
    if (entries.at(-1)?.intersectionRatio === 1) {read()}
  }, { root, threshold: 1 })
  observer.observe(end)
  return () => observer.disconnect()
}

/** Watch only the result delivered to the open transcript, never a possibly newer list entry. */
export function watchResult(
  page: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>,
  sessionId: string | undefined,
  resultId: string | undefined,
  observe: (read: () => void) => (() => void) | undefined,
  acknowledge: (id: string, result: string) => Promise<void>,
  onFailure: (error: unknown) => void,
) {
  if (!sessionId || !resultId) {return}
  let sent = false
  let disconnect: (() => void) | undefined
  let visit = 0
  const update = () => {
    const current = ++visit
    disconnect?.()
    if (sent || page.visibilityState !== 'visible') {return}
    disconnect = observe(() => {
      if (sent || visit !== current || page.visibilityState !== 'visible') {return}
      sent = true
      disconnect?.()
      void acknowledge(sessionId, resultId).catch((error: unknown) => {
        sent = false
        onFailure(error)
      })
    })
  }
  page.addEventListener('visibilitychange', update)
  update()
  return () => {
    visit++
    disconnect?.()
    page.removeEventListener('visibilitychange', update)
  }
}
