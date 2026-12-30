import type { Page } from '@playwright/test'
import { controls } from './browser-actions'
import { marker, program } from './browser-events'

type Reading = {
  clicks: Array<number>
  frames: Array<{ at: number; keep: number; append: string; pending: number; widgets: number }>
  leaks: number
  unsafe: boolean
}

declare global { interface Window { __liveReading: Reading } }

export async function watchPage(page: Page, code: boolean) {
  await page.addInitScript(({ forbidden, source, example }) => {
    const protocol = new RegExp(forbidden, 'i')
    const view = new RegExp(source, 'im')
    const log: Reading = { clicks: [], frames: [], leaks: 0, unsafe: false }
    window.__liveReading = log
    document.addEventListener('click', event => {
      const button = document.querySelector('[data-testid=send-button]')
      if (event.isTrusted && button && event.composedPath().includes(button)) {log.clicks.push(Date.now())}
    }, true)
    let previous = ''
    new MutationObserver(() => {
      if (document.querySelector('[data-testid=reply-error],[data-testid=composer-error],[data-testid=thinking-panel],[data-testid=thinking-step],[data-testid=bash-run]')) {log.unsafe = true}
      const replies = [...document.querySelectorAll<HTMLElement>('[data-testid=assistant-text]')]
      const text = replies.map(el => el.innerText).join('\n')
      const labels = [...document.querySelectorAll('[aria-label],[aria-valuetext],[aria-describedby],[aria-labelledby],[title]')].flatMap(el => [
        el.getAttribute('aria-label'), el.getAttribute('aria-valuetext'), el.getAttribute('title'),
        ...['aria-labelledby', 'aria-describedby'].flatMap(attr => el.getAttribute(attr)?.split(/\s+/).map(id => document.getElementById(id)?.textContent) ?? []),
      ]).filter(Boolean).join('\n')
      if (protocol.test(text) || protocol.test(labels) || (!example && (view.test(text) || view.test(labels)))) {log.leaks++; return}
      if (/@example\.test|Bearer\s+\S+|\/tmp\/bangent-live-/i.test(`${text}\n${labels}`)) {log.unsafe = true}
      if (log.unsafe || log.leaks) {return}
      const pending = document.querySelectorAll('[data-testid=pending-message]').length
      const widgets = document.querySelectorAll('[data-testid=openui]').length
      const last = log.frames.at(-1)
      if (previous === text && last?.pending === pending && last.widgets === widgets) {return}
      let keep = 0
      while (keep < text.length && text[keep] === previous[keep]) {keep++}
      log.frames.push({ at: Date.now(), keep, append: text.slice(keep), pending, widgets })
      previous = text
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['aria-label', 'aria-labelledby', 'aria-describedby', 'aria-valuetext', 'title', 'hidden'] })
  }, { forbidden: marker.source, source: program.source, example: code })
}

export function readPage(page: Page) {return page.evaluate(() => window.__liveReading)}

export async function state(page: Page) {
  const sheet = page.getByTestId('openui')
  const content = await page.evaluate(() => {
    const focus = document.activeElement
    const list = document.querySelector('[data-testid=message-list]')
    const reply = [...document.querySelectorAll<HTMLElement>('[data-testid=assistant-text]')]
    return {
      focus: { tag: focus?.tagName, role: focus?.getAttribute('role'), id: focus?.getAttribute('data-testid'),
        label: focus?.getAttribute('aria-label') ?? [...document.querySelectorAll('label')].find(label => label.control === focus)?.innerText },
      users: [...document.querySelectorAll<HTMLElement>('[data-testid=user-message] p')].map(el => el.textContent ?? ''),
      replies: reply.map(el => el.innerText),
      preview: document.querySelector('[data-testid=composer] [role=status]')?.textContent,
      pending: list?.querySelectorAll('[data-testid=pending-message]').length ?? 0,
      tables: reply.flatMap(el => [...el.querySelectorAll('table')].flatMap(t => t.getClientRects().length ? [{
        label: t.getAttribute('aria-label'), rows: [...t.rows].map(row => [...row.cells].map(cell => cell.innerText)),
      }] : [])),
      charts: reply.flatMap(el => [...el.querySelectorAll('svg[role=img],table svg')].flatMap(svg => svg.getClientRects().length ? [{
        label: svg.getAttribute('aria-label'), shapes: [...svg.querySelectorAll('path,rect,circle,polygon,polyline,line,text')].map(shape =>
          [shape.tagName, ...shape.getAttributeNames().flatMap(name => /^(?:d|points|x|y|x1|x2|y1|y2|width|height|cx|cy|r)$/.test(name) ? [`${name}=${shape.getAttribute(name)}`] : [])]),
      }] : [])),
      buttons: reply.flatMap(el => [...el.querySelectorAll('button')].flatMap(b => b.getClientRects().length ? [{
        label: b.getAttribute('aria-label') ?? b.innerText, role: b.getAttribute('role'), disabled: b.disabled,
        selected: b.getAttribute('aria-selected'), expanded: b.getAttribute('aria-expanded'),
      }] : [])),
    }
  })
  return { ...content, controls: await controls(sheet) }
}
