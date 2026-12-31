import type { SessionListEntry } from '@bangent/sdk'

export function sessionStatus(session: SessionListEntry) {
  if (session.waiting) {return 'waiting'}
  return session.result?.outcome ?? (session.running ? 'running' : undefined)
}

// The marker can land on the metrics row. Check the text fragments of the
// final line, not its full-width block (empty space beside a reply may overlap).
function coveringLayer(root: HTMLElement, marker: DOMRect) {
  const layers = document.querySelectorAll('[role="dialog"], [popover]')
  if (!layers.length) {return}
  const overlaps = (line: DOMRect) => {
    for (const layer of layers) {
      const box = layer.getBoundingClientRect()
      if (box.bottom > line.top && box.top < line.bottom && box.right > line.left && box.left < line.right) {return layer}
    }
  }
  const cover = overlaps(marker)
  if (cover) {return cover}
  const row = root.querySelector('[data-result-content]')
  if (!row) {return}
  const text = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let last: DOMRect | undefined
  for (let node = text.lastChild(); node; node = text.previousNode()) {
    range.selectNodeContents(node)
    for (const line of Array.from(range.getClientRects()).reverse()) {
      if (!line.width || !line.height) {continue}
      last ??= line
      if (line.bottom <= last.top) {return}
      const layer = overlaps(line)
      if (layer) {return layer}
    }
  }
}

export function observeResultEnd(root: HTMLElement, read: () => void) {
  const end = root.querySelector('[data-result-end]')
  if (!end) {return}
  const viewport = window.visualViewport
  const changes = new ResizeObserver(() => check())
  const visible = () => {
    if (!root.contains(end) || root.closest('[inert], [data-workspace-paused], [aria-hidden="true"]')) {return false}
    const rect = end.getBoundingClientRect()
    const layer = coveringLayer(root, rect)
    if (layer) {
      // Removing the popover resizes it to zero without moving the transcript.
      changes.observe(layer)
      return false
    }
    changes.disconnect()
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
    // rAF runs before paint. Let input queued during the second presentation
    // interrupt the visit before committing the still-visible result.
    frame = requestAnimationFrame(() => {
      if (!visible()) {return}
      frame = requestAnimationFrame(() => {
        if (visible()) {frame = requestAnimationFrame(() => {if (visible()) {read()}})}
      })
    })
  }
  const observer = new IntersectionObserver((entries) => {
    if (entries.at(-1)?.intersectionRatio === 1) {check()}
    else {cancelAnimationFrame(frame)}
  }, { threshold: 1 })
  observer.observe(end)
  // Recheck a visible result when the workspace can acknowledge it again.
  const workspace = new MutationObserver(check)
  workspace.observe(document.body, { attributes: true, attributeFilter: ['inert', 'data-workspace-paused'] })
  viewport?.addEventListener('resize', check)
  viewport?.addEventListener('scroll', check)
  return () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
    workspace.disconnect()
    changes.disconnect()
    viewport?.removeEventListener('resize', check)
    viewport?.removeEventListener('scroll', check)
  }
}

/** Watch only the result delivered to the open transcript, never a possibly newer list entry. */
export function watchResult(
  page: Pick<Document, 'visibilityState' | 'hasFocus' | 'addEventListener' | 'removeEventListener'> & { defaultView: EventTarget | null },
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
  const foreground = () => page.visibilityState === 'visible' && page.hasFocus()
  const update = () => {
    const current = ++visit
    disconnect?.()
    if (sent || !foreground()) {return}
    disconnect = observe(() => {
      if (sent || visit !== current || !foreground()) {return}
      sent = true
      disconnect?.()
      void acknowledge(sessionId, resultId).catch((error: unknown) => {
        sent = false
        onFailure(error)
      })
    })
  }
  page.defaultView?.addEventListener('blur', update)
  page.defaultView?.addEventListener('focus', update)
  page.addEventListener('visibilitychange', update)
  update()
  return () => {
    visit++
    disconnect?.()
    page.defaultView?.removeEventListener('blur', update)
    page.defaultView?.removeEventListener('focus', update)
    page.removeEventListener('visibilitychange', update)
  }
}
