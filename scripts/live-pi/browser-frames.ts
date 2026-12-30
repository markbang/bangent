import type { Page } from '@playwright/test'
import tokens from '../../docs/design/tokens.json' with { type: 'json' }
import { choiceMirror } from './browser-actions'
import { state } from './browser-page'
import { requireThat } from './text'

type Phase = 'answer' | 'sample' | 'edited' | 'follow' | 'preview' | 'history'
type Frame = Awaited<ReturnType<typeof measure>> & { phase: Phase; part: number }
const rgb = (hex: string) => `rgb(${[1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16)).join(', ')})`

async function settled(page: Page, scheme: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>(resolve => {requestAnimationFrame(() => requestAnimationFrame(() => resolve()))})
  })
  // Keep this predicate synchronous: a Promise itself satisfies Playwright's truthiness check.
  await page.waitForFunction(theme => getComputedStyle(document.documentElement).colorScheme === theme &&
    document.fonts.status === 'loaded' && !document.getAnimations().some(a =>
      (a.pending || a.playState === 'running') && a.effect?.getTiming().iterations !== Infinity), scheme)
}

async function facts(page: Page) {
  const { users, replies, preview, controls, focus } = await state(page)
  return { users, replies, preview, focus, controls: controls.map(({ label, kind, value, disabled }) => ({ label, kind, value, disabled })) }
}

// The edit target survives a follow-up, but the last assistant message can be plain prose.
function measure(page: Page) {
  return page.getByTestId('transcript-scroll').evaluate((port, mirror) => {
    const sheet = port.querySelector('[data-testid=openui]')
    const replies = [...port.querySelectorAll('[data-testid=assistant-text]')]
    const last = replies.at(-1)
    if (!last) {throw new Error('missing-reply')}
    const start = (sheet ?? replies[0]).getBoundingClientRect()
    const end = last.getBoundingClientRect()
    const x = Math.floor(Math.min(start.left, end.left)), y = Math.floor(start.top)
    const box = { x, y, width: Math.ceil(Math.max(start.right, end.right)) - x, height: Math.ceil(end.bottom) - y }
    const view = port.getBoundingClientRect()
    const jump = document.querySelector('[data-testid=jump-to-latest]')?.getBoundingClientRect()
    const top = Math.ceil(view.top), bottom = Math.floor(Math.min(view.bottom, jump ? jump.top - 8 : innerHeight))
    const clipY = Math.max(y, top)
    const clip = { x, y: clipY, width: box.width, height: Math.min(y + box.height, bottom) - clipY }
    const mirrors: Array<{ kind: string; opacity: string; pointerEvents: string; paired: boolean }> = []
    const targets = [...(sheet?.querySelectorAll('button, input:not([type=hidden]), textarea, select, [role=radio], [role=checkbox]') ?? [])]
      .flatMap(el => {
        if (!el.checkVisibility()) {return []}
        if (el.matches(mirror)) {
          const owner = el.previousElementSibling
          const { opacity, pointerEvents } = getComputedStyle(el)
          const paired = !!owner && owner.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
            owner.getAttribute('aria-checked') === String(el.matches(':checked')) && owner.matches(':disabled,[aria-disabled=true]') === el.matches(':disabled')
          mirrors.push({ kind: el.getAttribute('type') ?? '', opacity, pointerEvents, paired })
          return []
        }
        const r = el.getBoundingClientRect()
        // ChoiceSelect paints the selected text under a full-size native hit target.
        const visibility = { opacityProperty: true, visibilityProperty: true }
        const select = el.matches('select') && el.parentElement?.querySelector<HTMLSelectElement>(':scope > select')
        let picker
        if (select && select === el && getComputedStyle(select).opacity === '0') {
          const text = el.parentElement?.querySelector(':scope > span[aria-hidden=true]')
          const box = text?.getBoundingClientRect()
          picker = { display: text?.textContent, selected: select.selectedOptions[0]?.label, value: select.value,
            painted: !!text?.checkVisibility(visibility) && !!box && box.width > 0 && box.height > 0 &&
              box.left >= r.left && box.right <= r.right && box.top >= r.top && box.bottom <= r.bottom,
            interactive: el.checkVisibility({ visibilityProperty: true }) && getComputedStyle(el).pointerEvents !== 'none' }
        }
        const visible = (picker ? picker.painted && picker.interactive : el.checkVisibility(visibility)) && r.width > 0 && r.height > 0 &&
          r.top >= clipY && r.bottom <= clipY + clip.height && r.left >= x && r.right <= x + box.width
        const hit = visible && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        const field = el.matches('select') ? el.parentElement : el.matches('input:not([type=range]), textarea:not(fieldset textarea)') ? el : null
        return [{ x: r.x, y: r.y, width: r.width, height: r.height, kind: el.getAttribute('role') ?? el.getAttribute('type') ?? el.tagName,
          checked: el.getAttribute('aria-checked') ?? undefined, disabled: el.matches(':disabled,[aria-disabled=true]'),
          visible, hit, picker, focused: document.activeElement === el,
          fill: field ? getComputedStyle(field).backgroundColor : undefined }]
      })
    const unsafe = /@example\.test|Bearer\s+\S+|\/tmp\/bangent-live-/i
    return { width: innerWidth, height: innerHeight, dark: matchMedia('(prefers-color-scheme: dark)').matches,
      background: getComputedStyle(document.body).backgroundColor, surface: sheet && getComputedStyle(sheet).backgroundColor,
      scrollWidth: document.documentElement.scrollWidth, scrollTop: port.scrollTop, top, bottom, box, clip, targets, mirrors,
      unsafe: unsafe.test(document.body.innerText) || [...document.querySelectorAll<HTMLInputElement>('input,textarea,select')].some(el => unsafe.test(el.value)) ||
        [...document.querySelectorAll<HTMLElement>('[role=alert]')].some(el => el.getClientRects().length && el.innerText.trim()) }
  }, choiceMirror)
}

type Picker = Frame['targets'][number]['picker']

export function verifyMaterial(info: Pick<Frame, 'dark' | 'background' | 'surface' | 'mirrors'> & { targets: Array<{ fill?: string; picker?: Picker }> }) {
  const colors = tokens.color[info.dark ? 'dark' : 'light']
  const fields = new Set([rgb(colors.surface), rgb(colors.surface2)])
  requireThat(info.mirrors.every(m => (m.kind === 'checkbox' || m.kind === 'radio') && m.paired && m.opacity === '0' &&
    m.pointerEvents === 'none'), 'frame-mirror')
  requireThat(info.targets.every(({ picker }) => !picker || (picker.painted && picker.interactive && !!picker.value &&
    picker.display === picker.value && picker.selected === picker.value)), 'frame-picker')
  requireThat(info.background === rgb(colors.paper) && (info.surface === null || info.surface === rgb(colors.surface)) &&
    info.targets.every(t => t.fill === undefined || fields.has(t.fill)), 'frame-material')
}

export async function photograph(page: Page, directory: string, phase: Phase, shots: Array<string>, frames: Array<Frame>, check: () => Promise<void>) {
  const original = await facts(page)
  const focus = await page.evaluateHandle(() => document.activeElement)
  const port = page.getByTestId('transcript-scroll')
  for (const width of [1440, 390]) {
    const height = width === 1440 ? 900 : 844
    await page.setViewportSize({ width, height })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await settled(page, colorScheme)
      const reached = new Set<number>()
      let covered = 0, offset = 0
      for (let part = 1; ; part++) {
        requireThat(part <= 99, 'frame-limit')
        await port.evaluate((node, start) => {
          const first = node.querySelector('[data-testid=openui]') ?? node.querySelector('[data-testid=assistant-text]')
          if (!first) {throw new Error('missing-reply')}
          return node.scrollTo({ top: node.scrollTop + first.getBoundingClientRect().top - node.getBoundingClientRect().top + start - 8 })
        }, offset)
        await settled(page, colorScheme)
        await check()
        const info = await measure(page)
        const { box, clip, targets } = info
        requireThat(!info.unsafe && info.width === width && info.height === height && info.dark === (colorScheme === 'dark'), 'unsafe-frame')
        verifyMaterial(info)
        requireThat(info.scrollWidth === width && box.x >= 0 && box.x + box.width <= width, 'viewport-overflow')
        const from = clip.y - box.y
        requireThat(from <= covered && from + clip.height > covered, 'frame-gap')
        covered = from + clip.height
        targets.forEach((t, i) => {if (t.visible && (t.disabled || t.hit)) {reached.add(i)}})
        const screen = await page.screenshot({ caret: 'initial' })
        const region = await page.screenshot({ caret: 'initial', clip })
        await check()
        requireThat(Bun.deepEquals(info, await measure(page)), 'frame-drift')
        requireThat(await focus.evaluate(el => document.activeElement === el) && Bun.deepEquals(original, await facts(page)), 'frame-state')
        const stem = `${phase}-${width}-${colorScheme}`, suffix = part === 1 ? '' : `-${part}`
        const pageName = `${stem}-page${suffix}.png`, replyName = `${stem}-reply${suffix}.png`
        await Bun.write(`${directory}/${pageName}`, screen)
        await Bun.write(`${directory}/${replyName}`, region)
        shots.push(pageName, replyName)
        frames.push({ phase, part, ...info })
        if (covered === box.height) {
          requireThat(targets.every((_, i) => reached.has(i)), 'frame-target')
          break
        }
        offset = covered - Math.floor(clip.height / 3)
      }
    }
  }
  await focus.dispose()
}
