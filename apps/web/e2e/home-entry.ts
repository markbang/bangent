import { expect } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import { homeStep } from './home-project'
import type { HomeRead, ReadStep } from './home-project'

// Hold real responses, not the list stream. An initial unscoped read can be superseded by the requested project.
export async function hold(page: Page, read: HomeRead, project?: string, refresh?: () => Promise<void>) {
  const ready = Promise.withResolvers<Request>()
  const replacement = Promise.withResolvers<void>()
  let first: Request | undefined
  const held = new Set<Request>()
  const context = page.context()
  let done = Promise.withResolvers<Request | undefined>()
  let generation = 0
  const note = (step: ReadStep) => homeStep(context, `${read}.${generation}.${step}`)
  const gate = Promise.withResolvers<boolean>()
  await page.route(url => url.pathname === `/api/${read}` && (read !== 'sessions' || url.searchParams.has('limit')), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const scope = url.searchParams.get(read === 'workbench' ? 'project' : 'scope')
    if (scope !== (project ?? null)) {await gate.promise; return route.continue()}
    // A replacement can arrive before the first upstream read has made the gate ready.
    if (read === 'workbench') {
      generation++
      held.clear()
      held.add(request)
      note('held')
      first ??= request
      if (request !== first) {
        done.resolve(undefined)
        done = Promise.withResolvers<Request | undefined>()
        replacement.resolve()
        if (!(await gate.promise)) {note('continue'); return route.continue()}
      }
    }
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    if (refresh && request === first) {
      await refresh()
      await replacement.promise
      await expect.poll(() => request.failure()).toMatchObject({ errorText: 'net::ERR_ABORTED' })
    }
    // A one-row counts refresh is not the rail page, even on an unscoped home.
    if (read !== 'sessions' || url.searchParams.get('limit') !== '1') {
      if (read !== 'workbench') {held.add(request)}
      if (held.has(request)) {note('upstream-ok')}
      ready.resolve(request)
    }
    if (await gate.promise) {await route.abort('failed')}
    else {
      if (held.has(request)) {note('fulfill')}
      await route.fulfill({ response })
    }
  })
  // Latch each generation's browser terminal, even during the previous generation's paint.
  const finish = (request: Request) => {
    if (!held.has(request)) {return}
    const failure = request.failure()?.errorText
    if (failure === 'net::ERR_ABORTED') {
      note('aborted')
      if (read !== 'workbench') {return}
    } else {note(!failure ? 'finished' : failure === 'net::ERR_FAILED' ? 'failed' : 'network-error')}
    done.resolve(request)
  }
  const consumed = async (request: Request) => {
    await expect.poll(async () => {
      const receipt = await page.evaluate(() => window.workReceipt?.())
      if (!held.has(request)) {return}
      if (receipt?.generation === generation && receipt.live && receipt.transferred && receipt.decoded) {return}
      return { generation, receipt }
    }, 'Current workbench transfer and page decode').toBeUndefined()
  }
  return {
    ready: ready.promise,
    async release(fail = false, afterDelivery?: () => Promise<void>) {
      await ready.promise
      context.on('requestfinished', finish)
      context.on('requestfailed', finish)
      try {
        note(fail ? 'reject' : 'release')
        gate.resolve(fail)
        for (;;) {
          const delivered = await done.promise
          if (!delivered || !held.has(delivered)) {continue}
          if (fail) {expect(delivered.failure()).toMatchObject({ errorText: 'net::ERR_FAILED' })}
          else {
            // Chromium can report loadingFailed after a complete transfer. Only the live page can prove consumption.
            if (read !== 'workbench' || delivered.failure()?.errorText !== 'net::ERR_ABORTED') {expect(delivered.failure()).toBeNull()}
            if (read === 'workbench') {
              await consumed(delivered)
              if (!held.has(delivered)) {continue}
              note('consumed')
            }
            expect(delivered.existingResponse()?.ok()).toBe(true)
          }
          if (afterDelivery) {
            // Force a real replacement between the browser terminal and the gate's paint check.
            await afterDelivery()
            await expect.poll(() => held.has(delivered)).toBe(false)
            afterDelivery = undefined
          }
          await stage(page, `${read} ${fail ? 'failed' : 'delivered'}`)
          if (read === 'workbench' && !fail && held.has(delivered)) {await consumed(delivered)}
          if (held.has(delivered)) {note('painted'); return delivered}
        }
      } finally {
        context.off('requestfinished', finish)
        context.off('requestfailed', finish)
      }
    },
    cancel: () => gate.resolve(true),
  }
}

type Picker = { contentId: string; search: number; list: number }
type Layer = { click: number; root: number; backdrop?: number; frozen: Array<number>; picker?: Picker }
type Probe = 'direct' | { front: number; under: number; frozen?: number; hit: string }
type Box = { x: number; y: number; width: number; height: number }
type Target = Box & {
  node: number
  probes: Array<Probe>
  inert?: number
  available: boolean
  visible: boolean
  enabled: boolean
  hit: string | null
  ownsCenter: boolean
  clear: boolean
  section?: string
  label?: string
  labelWidth?: number
  chrome?: {
    minWidth: number; borderLeft: number; paddingLeft: number; gap: number
    iconWidth: number; paddingRight: number; borderRight: number
  }
}
type Intent = 'tools' | 'review' | 'answer'
type Frame = {
  at: number
  modelHits?: { original: number; retained: number; covered: number; foreign: number }
  intent?: Intent
  typed: string
  targets: Record<string, Target>
  issues: Array<string>
  focus: string
  draft?: string
  loadingProject: boolean
  popup: boolean
  layer?: Layer
  location: string
  overflow: number
}

type Action = {
  at: number; kind: string; target: string; node?: number; opened?: number; search?: number; list?: number
  x?: number; y?: number; intent?: Intent
}
declare global {
  interface Window {
    homeEntry: { frames: Array<Frame>; actions: Array<Action>; intent?: Intent }
    homeNode: (el: Element | null) => number
  }
}

// Install before navigation. Keep only changes, including a one-frame loss of a previously hittable target.
export function observeHome() {
  const log: Window['homeEntry'] = { frames: [], actions: [] }
  window.homeEntry = log
  const recent = 'recent-session-row'
  const name = (el: Element | null) => {
    if (!el) {return ''}
    const id = el.getAttribute('data-testid')
    if (id === recent) {return `${id}:${el.getAttribute('title')}`}
    return id ?? el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName
  }
  const controls = 'button,textarea,h1,input,select,a[href],summary,[role="button"],[role="link"],[contenteditable="true"]'
  const overlay = '[role="dialog"], [role="menu"], [role="listbox"]'
  const content = '[data-slot="combobox-content"], [data-slot="dialog-content"]'
  const mask = '[data-slot="dialog-backdrop"]'
  const nodes = new WeakMap<Element, number>()
  let serial = 0
  const node = (el: Element | null) => {
    if (!el) {return 0}
    const id = nodes.get(el) ?? ++serial
    nodes.set(el, id)
    return id
  }
  window.homeNode = node
  let down: Element | null = null
  let opening: { trigger: Element; click: number; inert: Set<Element> } | undefined
  let typed = ''
  for (const kind of ['pointerdown', 'click', 'focusout', 'focusin', 'input'] as const) {
    document.addEventListener(kind, event => {
      const el = event.composedPath().find((item): item is Element => 'closest' in item && typeof item.closest === 'function')
      if (!event.isTrusted || !el) {return}
      if (kind === 'input' && name(el) === 'composer-input' && 'value' in el && typeof el.value === 'string') {typed = el.value}
      const control = el.closest(controls)
      if (kind === 'pointerdown') {down = control}
      if (kind === 'click' && !document.querySelector(`${overlay},${content},${mask}`)) {
        opening = control && control === down && control.matches('[aria-haspopup="dialog"]')
          ? { trigger: control, click: log.actions.length, inert: new Set(document.querySelectorAll('[inert]')) } : undefined
      }
      log.actions.push({ at: performance.now(), kind, target: name(control), node: node(control), intent: log.intent,
        ...('clientX' in event && { x: event.clientX, y: event.clientY }) })
    }, true)
  }
  const pickerParts = (root: Element, trigger: Element, issues: Array<string>) => {
    if (!root.matches('[data-slot="combobox-content"]') || !trigger.matches('button[data-slot="combobox-trigger"][aria-expanded="true"]')) {return}
    const search = root.querySelector(':scope > div > input[data-slot="combobox-input"][role="combobox"][aria-expanded="true"]')
    const list = root.querySelector(':scope > [data-slot="combobox-list"][role="listbox"]')
    const id = /^(ui-sdk-\S+)-content$/.exec(root.id)?.[1]
    if (!id || search?.id !== `${id}-input` || list?.id !== `${id}-list`) {return}
    // Both controls switch from the content to the list when the list registers.
    const listed = root.matches('[role="presentation"]')
    const controlled = listed ? list : root
    const only = (selector: string, ...expected: Array<Element>) => {
      const elements = document.querySelectorAll(selector)
      if (elements.length === expected.length && expected.every((el, i) => elements[i] === el)) {return true}
      issues.push(`Picker ${selector}: expected nodes ${expected.map(node)}, found ${[...elements].map(node)}`)
      return false
    }
    const inputs = '[data-slot="combobox-input"],[role="combobox"]'
    if ((!listed && !root.matches('[role="listbox"]')) || trigger.getAttribute('aria-controls') !== controlled.id
      || search.getAttribute('aria-controls') !== controlled.id
      || !only(`:popover-open,#${CSS.escape(root.id)}`, root)
      || !only(`:is(${content}) :is(${inputs}),#${CSS.escape(search.id)}`, search)
      || !only(`[data-slot="combobox-list"],#${CSS.escape(list.id)}`, list)
      || !only(`:is([data-slot="combobox-trigger"],${inputs})[aria-expanded="true"]`, trigger, search)
      || !only(`[aria-controls~="${CSS.escape(root.id)}"],[aria-controls~="${CSS.escape(list.id)}"]`, trigger, search)
      || !only(overlay, ...(listed ? [list] : [root, list]))) {return}
    return { contentId: root.id, search: node(search), list: node(list) }
  }
  // A portal's backdrop is a sibling, not a descendant. Only peel off the one open pair.
  const foreground = (issues: Array<string>) => {
    const [root, extra] = document.querySelectorAll(content)
    const [backdrop, second] = document.querySelectorAll(mask)
    const roles = document.querySelectorAll(overlay)
    if (!root && !backdrop && !roles.length) {return}
    const press = opening
    const modal = root?.matches('[role="dialog"][aria-modal="true"]')
    const controlsId = press?.trigger.getAttribute('aria-controls')
    const controlled = controlsId ? document.getElementById(controlsId) : null
    const picker = !modal && root && press ? pickerParts(root, press.trigger, issues) : undefined
    const paired = modal ? backdrop?.matches(':popover-open') && backdrop.parentElement === root.parentElement
      && [...roles].every(el => el === root || el === controlled) : !backdrop && !!picker
    if (!press || !root?.matches(':popover-open') || !paired || extra || second) {
      issues.push(`Unbound foreground: ${JSON.stringify({ click: press?.click, modal, controlsId, paired, picker,
        roots: [...document.querySelectorAll(`${content},${mask}`)].map(el => [node(el), el.getAttribute('data-slot'), el.matches(':popover-open')]),
        roles: [...roles].map(el => [node(el), el.getAttribute('role')]) })}`)
      return
    }
    const frozen = modal ? [...document.querySelectorAll('main [inert]')].flatMap(el => press.inert.has(el) ? [] : [node(el)]) : []
    const layer = { click: press.click, root: node(root), backdrop: backdrop && node(backdrop), frozen, picker }
    return { layer, part: (el: Element | null) => root.contains(el) ? root : backdrop?.contains(el) ? backdrop : null }
  }
  const under = (x: number, y: number, front: ReturnType<typeof foreground>) =>
    document.elementsFromPoint(x, y).filter(el => !front?.part(el))

  // Sweep the original rectangle at CSS pixel centres. Rounded corners aren't initially hot;
  // no old pixel may change hands, and even those corners must never hit a neighbour.
  let model: Box | undefined
  const hot = new Set<number>()
  const checkModel = (button: Element, box: Box, front: ReturnType<typeof foreground>) => {
    const initial = !model
    model ??= box
    let retained = 0
    let covered = 0
    let foreign = 0
    let pixel = 0
    for (let y = model.y + 0.5; y < model.y + model.height; y++) {
      for (let x = model.x + 0.5; x < model.x + model.width; x++, pixel++) {
        const top = document.elementFromPoint(x, y)
        const layer = front?.part(top)
        const hit = (layer ? under(x, y, front)[0] : top)?.closest(controls)
        if (hit === button) {
          if (initial) {hot.add(pixel)}
          if (hot.has(pixel)) {
            if (layer) {covered++} else {retained++}
          }
        } else if (hit) {foreign++}
      }
    }
    return { original: hot.size, retained, covered, foreign }
  }
  const measureModel = (button: Element, x: number, issues: Array<string>) => {
    const label = button.getAttribute('title') ?? ''
    const span = button.firstElementChild
    const icon = button.querySelector('svg')?.getBoundingClientRect()
    if (!span || !icon) {return { label }}
    const style = getComputedStyle(button)
    const px = (property: string) => {
      const value = style.getPropertyValue(property)
      if (!value.endsWith('px')) {issues.push(`Unresolved ${name(button)} ${property}: ${value}`)}
      return Number(value.slice(0, -2))
    }
    const chrome = {
      minWidth: px('min-width'), borderLeft: px('border-left-width'), paddingLeft: px('padding-left'),
      gap: px('column-gap'), iconWidth: icon.width, paddingRight: px('padding-right'), borderRight: px('border-right-width'),
    }
    const box = span.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(span)
    const text = range.getBoundingClientRect()
    if (span.textContent !== label || text.left !== box.left || text.width !== box.width ||
      box.left !== x + chrome.borderLeft + chrome.paddingLeft || icon.left !== box.right + chrome.gap) {
      issues.push(`Misaligned ${name(button)}: ${label}, text ${text.left}–${text.right}, box ${box.left}–${box.right}, icon ${icon.left}`)
    }
    return { label, labelWidth: box.width, chrome }
  }
  let last = ''
  const minimum = matchMedia('(pointer: coarse)').matches ? 44 : 24
  const sample = () => {
    const targets: Record<string, Target> = {}
    const issues: Array<string> = []
    const front = foreground(issues)
    for (const el of document.querySelectorAll('main header button, main footer h1, main footer button, main footer textarea')) {
      if (el.closest(overlay)) {continue}
      const { x, y, width, height } = el.getBoundingClientRect()
      if (!width || !height) {continue}
      const mid = x + width / 2
      const inert = el.closest('[inert]')
      const available = !el.matches(':disabled,[aria-disabled="true"],textarea[readonly]')
      const points = [y + 2, y + height / 2, y + height - 2]
      const hits = points.map(top => document.elementFromPoint(mid, top))
      const hit = hits[1]?.closest(controls) ?? null
      const probes = hits.map((top, index): Probe => {
        if (top?.closest(controls) === el) {return 'direct'}
        const part = front?.part(top)
        const stack = part ? under(mid, points[index], front) : []
        const below = stack[0]?.closest(controls) ?? null
        // Inert descendants leave the hit stack. Require an exposed ancestor and no intervening control.
        const frozen = inert && stack[0]?.contains(inert) && !stack.some(item => item.closest(controls)) ? node(inert) : undefined
        return { front: node(part ?? top), under: node(below), frozen,
          hit: `${top?.tagName ?? 'none'}#${node(top)} over ${stack[0]?.tagName ?? 'none'}#${node(stack[0])}` }
      })
      const id = name(el)
      const visible = el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      if (Object.hasOwn(targets, id)) {issues.push(`Duplicate target: ${id}`)}
      if (el.matches('button')) {
        if (!(el.getAttribute('aria-label') ?? el.textContent)?.trim()) {issues.push(`Unlabelled button: ${id}`)}
        if (!visible || Math.min(width, height) < minimum) {issues.push(`Hidden or undersized button: ${id}`)}
      }
      targets[id] = { x, y, width, height, visible, hit: hit && name(hit), ownsCenter: hit === el, section: el.closest('section')?.dataset.testid,
        ...(id === 'model-button' && measureModel(el, x, issues)),
        node: node(el), probes, available, inert: inert ? node(inert) : undefined,
        enabled: available && !inert, clear: probes.every(probe => probe === 'direct') }
    }
    const root = document.documentElement
    const frame = { targets, issues, intent: log.intent, typed, location: location.href, overflow: root.scrollWidth - root.clientWidth,
      draft: document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value,
      loadingProject: !!document.querySelector('[data-testid="chat-status"]')?.textContent?.includes('正在加载项目'),
      focus: document.activeElement === document.body ? 'BODY' : name(document.activeElement),
      popup: !!document.querySelector(overlay), layer: front?.layer }
    const key = JSON.stringify(frame)
    if (key !== last) {
      const at = performance.now()
      last = key
      const box = targets['model-button']
      const button = document.querySelector('[data-testid="model-button"]')
      const modelHits = !frame.loadingProject && button && box?.enabled && box.visible ? checkModel(button, box, front) : undefined
      log.frames.push({ at, ...frame, modelHits })
    }
    requestAnimationFrame(sample)
  }
  requestAnimationFrame(sample)
}

export async function stage(page: Page, label: string, intent?: Intent | null) {
  await page.evaluate(async step => {
    if (step.intent !== undefined) {window.homeEntry.intent = step.intent ?? undefined}
    window.homeEntry.actions.push({ at: performance.now(), kind: 'stage', target: step.label })
    await new Promise<void>(done => {requestAnimationFrame(() => requestAnimationFrame(() => done()))})
  }, { label, intent })
}

export function frames(page: Page): Promise<Array<Frame>> {
  return page.evaluate(() => window.homeEntry.frames)
}

export async function pressAt(page: Page, box: Box) {
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  if (page.viewportSize()?.width === 390) {
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    await page.touchscreen.tap(x, y)
  } else {await page.mouse.click(x, y)}
}

export async function pressOriginal(page: Page, target: string) {
  const { first, start } = await page.evaluate(id => ({
    first: window.homeEntry.frames.map(frame => frame.targets[id]).find(box => box?.enabled && box.ownsCenter && box.hit === id),
    start: window.homeEntry.actions.length,
  }), target)
  if (!first) {throw new Error(`No initial hit for ${target}`)}
  await pressAt(page, first)
  await stage(page, `pressed original ${target} coordinates`)
  const hits = await page.evaluate(index => window.homeEntry.actions.slice(index)
    .filter(event => event.kind === 'pointerdown' || event.kind === 'click'), start)
  expect(hits).toMatchObject([{ kind: 'pointerdown', target }, { kind: 'click', target }])
  return start
}

// Bind the very element verified by this scenario to its trusted press, including frames before focus settles.
export async function witnessLayer(locator: Locator, start: number) {
  await locator.evaluate((el, index) => {
    const { actions } = window.homeEntry
    const click = actions.slice(index).find(action => action.kind === 'click')
    const root = el.closest('[data-slot="combobox-content"],[data-slot="dialog-content"]')
    if (!click || !root) {throw new Error('No pressed layer to witness')}
    if (root.matches('[aria-modal="true"]') && !root.contains(document.activeElement)) {throw new Error('Modal did not take focus')}
    if (click.target === 'model-button') {
      const [list, extra] = root.querySelectorAll('[data-slot="combobox-list"]')
      if (!list || extra) {throw new Error('Missing or ambiguous model list')}
      click.search = window.homeNode(el)
      click.list = window.homeNode(list)
    }
    click.opened = window.homeNode(root)
  }, start)
}

export async function afterDismiss(page: Page, label = 'layer dismissed') {
  await stage(page, label)
  const { covered, last } = await page.evaluate(() => {
    const log = window.homeEntry.frames
    return { covered: [...log].reverse().find(frame => frame.popup), last: log.at(-1) }
  })
  if (!covered || !last || last.popup) {throw new Error('Missing open or direct frame at dismissal')}
  for (const [name, before] of Object.entries(covered.targets)) {
    if (!before.visible && !before.ownsCenter) {continue}
    const where = `${name} after dismissal`
    const target = last.targets[name]
    expect(target, where).toMatchObject({ node: before.node, x: before.x, y: before.y, visible: true, clear: true })
    checkHits(target, name, last, where)
  }
}

export async function aimAtEditor(page: Page) {
  await pressOriginal(page, 'composer-input')
  await expect(page.getByTestId('composer-input')).toBeFocused()
  await expect(page.getByTestId('composer-input')).toBeEditable()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

export function expectUpperEditor(page: Page, editor?: Box) {
  const viewport = page.viewportSize()
  if (!viewport || !editor) {throw new Error('Missing viewport or initial editor box')}
  const { height } = viewport
  expect(editor.y + editor.height / 2).toBeGreaterThan(height / 3)
  expect(editor.y).toBeLessThan(height * 0.45)
}

function checkModelLabel(first: Target, current: Target, at: string) {
  if (!first.chrome || first.labelWidth === undefined || current.labelWidth === undefined) {throw new Error(`Missing model geometry ${at}`)}
  expect(current.chrome, at).toEqual(first.chrome)
  const { minWidth, borderLeft, paddingLeft, gap, iconWidth, paddingRight, borderRight } = first.chrome
  // Predict each border box independently, including the first. The minimum can absorb some or all of a longer label.
  const natural = borderLeft + paddingLeft + current.labelWidth + gap + iconWidth + paddingRight + borderRight
  expect(current.width, at).toBe(Math.max(minWidth, natural))
  if (current.label === first.label) {
    expect(current.labelWidth, at).toBe(first.labelWidth)
    return first.width
  }
  expect([first.label, current.label], at).toEqual(['未选择模型', 'Fake 1 · fake'])
  for (const growth of [current.labelWidth - first.labelWidth, current.width - first.width]) {
    expect(growth, at).toBeGreaterThanOrEqual(0)
    expect(growth, at).toBeLessThanOrEqual(14) // one control glyph
  }
  return current.width
}

export async function expectStableEntry(page: Page, url: string, cold = false) {
  const entry = await page.evaluate(() => window.homeEntry)
  expectUpperEditor(page, checkEntry(entry, url, cold))
}

function checkHits(current: Target, name: string, frame: Frame, where: string) {
  const { probes, inert } = current
  const { layer } = frame
  const available = name !== 'send-button' || (!!frame.typed && !frame.loadingProject)
  const ownsCenter = probes[1] === 'direct'
  expect(probes, where).toHaveLength(3)
  expect(current, where).toMatchObject({ available, enabled: available && !inert, ownsCenter,
    clear: probes.every(probe => probe === 'direct'), ...(ownsCenter && { hit: name }) })
  if (inert) {
    expect(layer?.backdrop, where).toBeTruthy()
    expect(layer?.frozen, where).toContain(inert)
    expect(probes, where).not.toContain('direct')
  }
  for (const [index, probe] of probes.entries()) {
    if (probe === 'direct') {continue}
    const point = `${where} probe ${index}: ${JSON.stringify(probe)}`
    if (!layer || !probe.front || (probe.front !== layer.root && probe.front !== layer.backdrop)) {
      throw new Error(`Unexpected cover: ${point}`)
    }
    expect(probe.under, point).toBe(inert ? 0 : current.node)
    expect(probe.frozen, point).toBe(inert)
  }
}

function checkEntry(entry: Window['homeEntry'], url: string, cold: boolean) {
  const anchors = new Map<string, Target>()
  const notice = new Map<string, number>()
  let focused = false
  let retired = false
  let readyModel: Pick<Target, 'width' | 'labelWidth'> | undefined
  const { actions, frames: log } = entry
  let swept = false
  const openings = actions.filter(action => action.opened !== undefined)
  let seen = 0
  let previous: Frame | undefined
  expect(actions.filter(action => !action.intent && action.kind === 'focusout' && action.target === 'composer-input')).toEqual([])
  for (const frame of log) {
    const at = `at ${frame.at}ms`
    expect(frame.issues, at).toEqual([])
    expect(frame.location, at).toBe(url)
    expect(frame.overflow, at).toBe(0)
    const { layer } = frame
    expect(frame.popup, at).toBe(!!layer)
    if (layer) {
      const action = actions[layer.click]
      if (layer.picker) {
        expect(action, at).toMatchObject({ target: 'model-button', search: layer.picker.search, list: layer.picker.list })
      } else {expect(action.target, at).not.toBe('model-button')}
      if (previous?.layer) {
        expect(layer.click, at).toBe(previous.layer.click)
        expect(layer.root, at).toBe(previous.layer.root)
        expect(layer.backdrop, at).toBe(previous.layer.backdrop)
        expect(layer.picker?.contentId, at).toBe(previous.layer.picker?.contentId)
      } else {
        expect(action, at).toBe(openings[seen++])
        expect(action, at).toMatchObject({ kind: 'click', opened: layer.root })
        expect(action.at, at).toBeLessThanOrEqual(frame.at)
        expect(previous?.targets[action.target], at).toMatchObject({ node: action.node, enabled: true, clear: true })
        const down = actions.slice(0, layer.click).reverse().find(event => event.kind === 'pointerdown')
        expect(down, at).toMatchObject({ target: action.target, node: action.node })
      }
    }
    if (!frame.intent) {
      expect(frame.popup, at).toBe(false)
      if (focused) {expect(frame.focus, at).toBe('composer-input')}
    }
    focused ||= frame.focus === 'composer-input'
    if (frame.draft !== undefined) {
      expect(frame.draft, at).toBe(frame.typed)
      if (!frame.popup) {expect(frame.targets['composer-input'], at).toMatchObject({ enabled: true, visible: true, clear: true })}
    }
    if (frame.loadingProject) {expect(cold && !!frame.typed, at).toBe(true)}
    for (const [name, target] of Object.entries(frame.targets)) {
      if ((target.enabled || name === 'send-button') && (target.visible || target.ownsCenter) && !anchors.has(name)) {
        expect(name.trim(), at).not.toBe('')
        anchors.set(name, target)
      }
    }
    if (frame.intent === 'answer' && frame.popup && !Object.values(frame.targets).some(target => target.section === 'home-feed')) {retired = true}
    for (const [name, first] of anchors) {
      const current = frame.targets[name]
      const where = `${name} ${at}`
      if (retired && first.section === 'home-feed') {expect(current, where).toBeUndefined(); continue}
      expect(current, where).toBeDefined()
      let width = first.width
      if (name === 'model-button') {
        if (!frame.loadingProject && current.enabled) {
          const hits = frame.modelHits
          if (!hits) {throw new Error(`Missing model pixel sweep ${at}`)}
          expect(hits.original, where).toBeGreaterThan(0)
          if (!layer) {expect(hits.covered, where).toBe(0)}
          expect(hits.retained + hits.covered, where).toBe(hits.original)
          expect(hits.foreign, where).toBe(0)
          swept = true
        }
        width = checkModelLabel(first, current, where)
        if (current.label === 'Fake 1 · fake') {readyModel ??= { width, labelWidth: current.labelWidth }}
        if (readyModel) {expect(current, where).toMatchObject({ label: 'Fake 1 · fake', ...readyModel })}
        for (const [id, box] of Object.entries(frame.targets)) {
          if (id === name || !(box.visible || box.ownsCenter)) {continue}
          if (box.x < current.x + width && current.x < box.x + box.width &&
            box.y < current.y + current.height && current.y < box.y + box.height) {
            throw new Error(`Model button overlaps ${id} ${at}`)
          }
        }
      }
      // Only typing before projects arrive adds a notice. Its removal must restore the original anchor.
      const shifted = frame.loadingProject && ['empty-state', 'composer-input', 'attach-button', 'model-button', 'thinking-button', 'send-button'].includes(name)
      if (shifted && !notice.has(name)) {notice.set(name, current.y)}
      const y = shifted ? notice.get(name) : first.y
      expect(current, where).toMatchObject({ x: first.x, y, width, height: first.height, visible: true })
      const before = previous?.targets[name]
      if ((layer || previous?.layer) && before) {expect(current.node, where).toBe(before.node)}
      checkHits(current, name, frame, where)
    }
    previous = frame
  }
  expect(previous?.popup, 'Missing direct frame after dismissal').toBe(false)
  expect(seen, 'Missing opening sample').toBe(openings.length)
  for (const name of ['project-picker', 'empty-state', '记忆与偏好', 'composer-input', 'attach-button', 'model-button', 'send-button']) {
    expect(anchors.has(name), `Missing initial target: ${name}`).toBe(true)
  }
  expect(readyModel).toBeDefined()
  expect(swept, 'Missing model pixel sweep').toBe(true)
  return anchors.get('composer-input')
}
