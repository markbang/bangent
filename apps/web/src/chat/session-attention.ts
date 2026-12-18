import type { SessionListEntry } from '@bangent/sdk'

export function sessionStatus(session: SessionListEntry) {
  if (session.waiting) {return 'waiting'}
  return session.result?.outcome ?? (session.running ? 'running' : undefined)
}

export function observeResultEnd(root: HTMLElement, read: () => void) {
  const end = root.querySelector('[data-result-end]')
  if (!end) {return}
  const viewport = window.visualViewport
  const visible = () => {
    if (!root.contains(end) || root.closest('[inert], [aria-hidden="true"]')) {return false}
    const rect = end.getBoundingClientRect()
    const port = root.getBoundingClientRect()
    const top = viewport?.offsetTop ?? 0
    const left = viewport?.offsetLeft ?? 0
    return rect.height > 0 && rect.width > 0 && rect.top >= Math.max(port.top, top) && rect.left >= Math.max(port.left, left) &&
      rect.bottom <= Math.min(port.bottom, top + (viewport?.height ?? innerHeight)) && rect.right <= Math.min(port.right, left + (viewport?.width ?? innerWidth)) &&
      end.parentElement?.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  }
  let frame = 0
  const check = () => {
    cancelAnimationFrame(frame)
    // Intersection reports layout, not a presented frame. Recheck across a paint.
    frame = requestAnimationFrame(() => {
      if (visible()) {frame = requestAnimationFrame(() => {if (visible()) {read()}})}
    })
  }
  const observer = new IntersectionObserver((entries) => {
    if (entries.at(-1)?.intersectionRatio === 1) {check()}
    else {cancelAnimationFrame(frame)}
  }, { threshold: 1 })
  observer.observe(end)
  viewport?.addEventListener('resize', check)
  viewport?.addEventListener('scroll', check)
  return () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
    viewport?.removeEventListener('resize', check)
    viewport?.removeEventListener('scroll', check)
  }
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
