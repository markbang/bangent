import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import tokens from '../../../docs/design/tokens.json' with { type: 'json' }
import { capture, expectPresented, rgb } from './capture'
import { expectUpperEditor, hold } from './home-entry'
import { ownerClient } from './owner-client'

type Theme = 'light' | 'dark'
const dir = process.env.CHAT_UI_SCREENSHOT_DIR

function rest(theme: Theme) {
  const palette = tokens.color[theme]
  return { text: rgb(palette.ink), placeholder: rgb(palette.ink3), background: rgb(palette.surface2), border: rgb(palette.hairline) }
}

// Install before navigation. Keep the first paintable editor and every subsequent rAF, including identical frames.
function observeColors() {
  const media = matchMedia('(prefers-color-scheme: dark)')
  const coarse = matchMedia('(pointer: coarse)')
  // A phone can have a hidden server-rendered rail before hydration; only pin its real drawer input.
  const selector = coarse.matches ? '[data-testid="sessions-sheet"] input[aria-label="搜索对话"]' : 'aside [data-testid="session-search"]'
  let original: Element | null = null
  const read = (at: number) => {
    const editor = document.querySelector('[data-testid="composer-input"]')
    const composer = document.querySelector('[data-testid="composer"]')
    const field = document.querySelector(selector)
    original ??= field
    const style = field && getComputedStyle(field)
    const hint = field && getComputedStyle(field, '::placeholder')
    const box = field?.getBoundingClientRect()
    const skeleton = document.querySelector('[data-testid="sessions-skeleton"] span')
    return { at, sampledAt: performance.now(), media: media.matches ? 'dark' : 'light', scheme: getComputedStyle(document.documentElement).colorScheme,
      coarse: coarse.matches, paper: getComputedStyle(document.documentElement).backgroundColor,
      skeleton: skeleton && getComputedStyle(skeleton).backgroundColor,
      editor: editor && composer && { y: editor.getBoundingClientRect().y, text: getComputedStyle(editor).color,
        placeholder: getComputedStyle(editor, '::placeholder').color, background: getComputedStyle(composer).backgroundColor },
      search: field && style && hint && box ? {
        text: style.color, placeholder: hint.color, background: style.backgroundColor, border: style.borderColor,
        opacity: style.opacity, hintOpacity: hint.opacity, shown: field.matches(':placeholder-shown'), original: original === field,
        hit: document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === field,
        running: field.getAnimations({ subtree: true }).length,
        x: box.x, y: box.y, width: box.width, height: box.height,
      } : null }
  }
  const log: Array<ReturnType<typeof read>> = []
  window.homeColors = log
  const sample = (at: number) => {log.push(read(at)); requestAnimationFrame(sample)}
  requestAnimationFrame(sample)
  return log
}

declare global {
  interface Window { homeColors: ReturnType<typeof observeColors> }
}

async function pendingHome(page: Page, baseURL: string, check: (held: () => Array<string>) => Promise<void>) {
  const api = await ownerClient(page.context(), baseURL)
  await expect.poll(async () => (await api.settings.diagnostics()).model.provider).toBe('fake')
  const { id } = await api.createProject({ name: '周末书展' })
  const work = await hold(page, 'workbench', id)
  const recent = await hold(page, 'sessions', id)
  try {
    await page.addInitScript(observeColors)
    await page.goto(`/?project=${encodeURIComponent(id)}`)
    const requests = await Promise.all([work.ready, recent.ready])
    const held = () => requests.map(request => {
      expect(request.existingResponse()).toBeNull()
      expect(request.failure()).toBeNull()
      return new URL(request.url()).pathname
    })
    await expect(page.getByTestId('project-picker')).toContainText(id)
    await expect(page.getByTestId('model-button')).toContainText('Fake 1')
    await expectPresented(page.getByTestId('composer-input'))
    await expect(page.locator('main footer section')).toHaveCount(0)
    expect(held()).toEqual(['/api/workbench', '/api/sessions'])
    await check(held)
  } finally {
    recent.cancel()
    work.cancel()
    await page.close()
    await api.deleteProject(id)
  }
}

async function sidebar(page: Page, touch: boolean, theme: Theme) {
  const rail = touch ? page.getByTestId('sessions-sheet') : page.locator('aside')
  if (touch) {await page.getByTestId('sessions-trigger').tap()}
  const field = rail.getByRole('textbox', { name: '搜索对话' })
  await expectPresented(field)
  await expect(field).toHaveAttribute('placeholder', '搜索对话')
  await expect(field).toHaveValue('')
  await expect(rail).toHaveCSS('background-color', rgb(tokens.color[theme].paper))
  const skeleton = rail.getByTestId('sessions-skeleton')
  await expect(skeleton).toBeInViewport({ ratio: 1 })
  await expect(skeleton.locator('span').first()).toHaveCSS('background-color', rgb(tokens.color[theme].surface2))
  return field
}

function luminance(color: string) {
  const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color)
  if (!parts) {return Number.NaN}
  const [r, g, b] = parts.slice(1).map(part => {
    const s = Number(part) / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(fg: string, bg: string) {
  const a = luminance(fg)
  const b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

async function switchTheme(page: Page, from: Theme, to: Theme, held: () => Array<string>) {
  const name = `switch-${page.viewportSize()!.width}-${from}-${to}`
  const start = await page.evaluate(() => window.homeColors.length)
  await page.waitForFunction(i => window.homeColors.length > i, start)
  const shots: Array<{ phase: string; start: number; end: number }> = []
  const shoot = async (phase: string) => {
    if (!dir) {return}
    const start = Date.now()
    await capture(page, `${name}-${phase}`)
    shots.push({ phase, start, end: Date.now() })
  }
  await shoot('before')
  const requested = Date.now()
  await page.emulateMedia({ colorScheme: to })
  await shoot('switch')
  // The PNG request is asynchronous. Only rAF samples identify the first changed frame.
  const settled = await page.waitForFunction(target => window.homeColors.slice(-2).every(frame =>
    frame.media === target && frame.scheme === target && frame.search?.running === 0), to, { timeout: 5000 }).catch((error: unknown) => {
    if (typeof error !== 'object' || error === null || !('name' in error) || error.name !== 'TimeoutError') {throw error}
    return null
  })
  if (settled) {await shoot('settled')}
  const { origin, samples } = await page.evaluate(i => ({ origin: performance.timeOrigin, samples: window.homeColors.slice(i) }), start)
  const frames = samples.map(({ at, sampledAt, media, scheme, coarse, search }, index) => ({ index, at, sampledAt, media, scheme, coarse, ...search,
    textRatio: search && contrast(search.text, search.background), hintRatio: search && contrast(search.placeholder, search.background) }))
  const firstChange = frames.findIndex(f => f.media !== from || f.scheme !== from || f.text !== frames[0].text ||
    f.placeholder !== frames[0].placeholder || f.background !== frames[0].background || f.border !== frames[0].border)
  const pending = held()
  if (dir) {
    await writeFile(`${dir}/${name}.json`, JSON.stringify({ from, to, held: pending, origin, requested, shots, firstChange, frames }, null, 2))
    const columns = ['index', 'at', 'sampledAt', 'media', 'scheme', 'coarse', 'text', 'placeholder', 'background', 'border',
      'textRatio', 'hintRatio', 'opacity', 'hintOpacity', 'shown', 'original', 'hit', 'running', 'x', 'y', 'width', 'height'] as const
    const rows = frames.map(frame => columns.map(key => frame[key]).join('\t'))
    await writeFile(`${dir}/${name}.tsv`, `${[columns.join('\t'), ...rows].join('\n')}\n`)
  }
  expect(settled, `Search never settled in ${to}: ${name}`).not.toBeNull()
  expect(frames[0]).toMatchObject({ media: from, scheme: from, ...rest(from) })
  expect(firstChange).toBeGreaterThan(0)
  expect(frames.at(-1)).toMatchObject({ media: to, scheme: to, ...rest(to), running: 0 })
  expect(frames.at(-1)?.hintRatio?.toFixed(2)).toBe(to === 'dark' ? '5.85' : '5.02')
  for (const frame of frames) {
    const where = `${name} frame ${frame.index} at ${frame.at}ms`
    expect(frame, where).toMatchObject({ coarse: page.viewportSize()!.width === 390, shown: true, hit: true, original: true, opacity: '1', hintOpacity: '1' })
    expect(frame.textRatio, where).toBeGreaterThanOrEqual(4.5)
    expect(frame.hintRatio, where).toBeGreaterThanOrEqual(4.5)
    if (frame.text === rest(to).text) {expect(frame.border, where).toBe(rest(to).border)}
  }
}

async function feedback(page: Page, field: Locator, touch: boolean) {
  const palette = tokens.color.light
  if (touch) {await page.getByTestId('sessions-close').press('Tab')}
  else {
    await field.hover()
    await expect(field).toHaveCSS('background-color', rgb(palette.surface))
    await page.mouse.down()
    expect(await field.evaluate(el => el.matches(':active'))).toBe(true)
    await page.mouse.up()
    await page.mouse.move(0, 0)
  }
  await expect(field).toBeFocused()
  await page.keyboard.insertText('早班')
  await expect(field).toHaveValue('早班')
  await expect(field).toHaveCSS('background-color', rgb(palette.surface))
  await expect(field).toHaveCSS('outline-style', 'solid')
  await expect(field).toHaveCSS('outline-color', rgb(palette.iris))
  await page.keyboard.press('Tab')
  await expect(field).not.toBeFocused()
  await expect(field).toHaveCSS('background-color', rgb(palette.surface2))
  if (touch) {
    await field.tap()
    await expect(field).toBeFocused()
    await expect(field).toHaveValue('早班')
  }
}

for (const touch of [false, true]) {
  const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }
  test.describe(`home colors ${viewport.width}`, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch, locale: 'zh-CN', colorScheme: 'light' })
    for (const colorScheme of ['light', 'dark'] as const) {
      test.describe(`cold ${colorScheme}`, () => {
        test.use({ colorScheme })
        test('both reads pending from the first editor frame', async ({ page, baseURL }) => {
          await pendingHome(page, baseURL!, async held => {
            const name = `unresolved-${viewport.width}-${colorScheme}`
            const input = page.getByTestId('composer-input')
            await expect(input).toBeEditable()
            await expect(page.getByTestId('send-button')).toBeDisabled()
            if (touch) {await expect(page.getByTestId('sessions-sheet')).toBeHidden()}
            else {await sidebar(page, false, colorScheme)}
            const before = held()
            await capture(page, name)
            const frames = await page.evaluate(() => window.homeColors)
            const after = held()
            const editor = (await input.boundingBox())!
            if (touch) {await sidebar(page, true, colorScheme)}
            const rail = await page.evaluate(() => window.homeColors.at(-1))
            if (dir) {await writeFile(`${dir}/${name}.json`, JSON.stringify({ before, after, frames, rail }, null, 2))}
            held()
            const palette = tokens.color[colorScheme]
            expect(rail).toMatchObject({ search: rest(colorScheme), skeleton: rgb(palette.surface2) })
            expectUpperEditor(page, editor)
            expect(editor.y).toBe(touch ? 314.5 : 317.5625)
            const first = frames.findIndex(frame => frame.editor)
            expect(first).toBeGreaterThanOrEqual(0)
            for (const [index, frame] of frames.entries()) {
              expect(frame.media).toBe(colorScheme)
              if (index >= first || frame.paper !== 'rgba(0, 0, 0, 0)') {
                expect(frame).toMatchObject({ scheme: colorScheme, coarse: touch, paper: rgb(palette.paper) })
              }
              if (index >= first) {
                expect(frame.editor).toMatchObject({ y: editor.y, text: rgb(palette.ink), placeholder: rgb(palette.ink3), background: rgb(palette.surface) })
              }
              if (frame.search) {expect(frame.search).toMatchObject(rest(colorScheme))}
              if (frame.skeleton) {expect(frame.skeleton).toBe(rgb(palette.surface2))}
            }
          })
        })
      })
    }
    test('search stays readable through both system theme changes', async ({ page, baseURL }) => {
      await pendingHome(page, baseURL!, async held => {
        const field = await sidebar(page, touch, 'light')
        await switchTheme(page, 'light', 'dark', held)
        await switchTheme(page, 'dark', 'light', held)
        await feedback(page, field, touch)
      })
    })
  })
}
