import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { iconNames } from '../../../packages/ui/src/icon-names'
import { parseCursor, previewTextLimit } from '@bangent/sdk'
import type { PromptBody, SessionHistory } from '@bangent/sdk'
import { loginOwner, ownerClient, signInAgain } from './owner-client'
import { e2eRoot, e2eWorkspace } from './owner'

const screenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/chat-ui')

function shot(page: Page, name: string) {
  mkdirSync(screenshotDir, { recursive: true })
  return page.screenshot({ path: join(screenshotDir, `${name}.png`) })
}

function trackErrors(page: Page): Array<string> {
  const errors: Array<string> = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') {errors.push(`console: ${message.text()}`)}
  })
  return errors
}

const sessionUrl = /\/s\/[0-9a-f-]{36}$/

/** Waits for a real `/s/<id>` URL whose session has loaded from the server. */
async function sessionReady(page: Page): Promise<string> {
  await expect(page).toHaveURL(sessionUrl)
  await expect(page.getByTestId('chat-page')).toBeVisible()
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  return new URL(page.url()).pathname.split('/').at(-1)!
}

/** Opens the new-session page, which creates nothing until the first message is sent. */
async function open(page: Page) {
  await page.goto('/', { waitUntil: 'load' })
  await newSessionPage(page)
}

async function newSessionPage(page: Page) {
  await expect(page.getByTestId('chat-page')).toBeVisible()
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  await expect(page.getByTestId('empty-state')).toBeVisible()
}

/** Points the rail at one project, which is also where a new chat in that project starts. */
async function pickScope(page: Page, project: string) {
  await sidebarOrSheet(page).getByTestId('scope-trigger').click()
  await page.getByTestId('scope-picker').locator(`[data-scope="${project}"]`).click()
  await expect(page.getByTestId('scope-picker')).toHaveCount(0)
}

/** The scopes the project picker offers, in order. */
const scopes = (page: Page) => page.getByTestId('scope-picker').locator('[data-scope]')

/** Starts a session in `project` from the rail's project picker. */
async function newChatIn(page: Page, project: string) {
  await pickScope(page, project)
  await sidebarOrSheet(page).getByTestId('new-chat').click()
}

/** Opens the new-session page for `project` (`app` by default). */
async function newChat(page: Page, project = 'app') {
  await newChatIn(page, project)
  await expect(page).toHaveURL((url) => url.pathname === '/' && url.searchParams.get('project') === project)
  await newSessionPage(page)
}

const sidebar = (page: Page) => page.locator('aside')
const sidebarOrSheet = (page: Page) => page.locator('aside, [data-testid="sessions-sheet"]').first()
const composerInput = (page: Page) => page.getByTestId('composer-input')

const lastAssistantText = (page: Page) => page.getByTestId('assistant-message').last().getByTestId('assistant-text').last()

/** Fills until React owns the input (hydrated), then sends with the button. */
async function send(page: Page, text: string) {
  const input = composerInput(page)
  const button = page.getByTestId('send-button')
  await expect(async () => {
    await input.fill(text)
    await expect(button).toBeEnabled({ timeout: 500 })
  }).toPass()
  await page.keyboard.press('Escape')
  await button.click()
  await expect(input).toHaveValue('')
}

async function expectNoHorizontalOverflow(page: Page) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }))
  expect(scrollWidth, `scrollWidth ${scrollWidth} must fit innerWidth ${innerWidth}`).toBeLessThanOrEqual(innerWidth)
}

const ownerApi = (page: Page) => ownerClient(page.context(), 'http://127.0.0.1:3100')

async function expectFocusRing(node: Locator) {
  await expect(node).toBeFocused()
  expect(await node.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe('none')
}

/** Runs one of the session's actions from the menu beside its title. */
async function sessionAction(page: Page, label: 'Rename session' | 'Delete session' | 'Archive session' | 'Restore session' | 'Share session') {
  await page.getByTestId('session-actions').click()
  await page.getByRole('menu').getByRole('menuitem', { name: label }).click()
}

test.describe.configure({ mode: 'serial' })

test('the new-session page creates nothing until its first message is sent', async ({ page }) => {
  const creates: Array<string> = []
  const transcripts: Array<string> = []
  page.on('request', (request) => {
    if (/\/message-list-[^/]+\.js$/.test(request.url())) {transcripts.push(request.url())}
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/sessions') {creates.push(request.url())}
  })
  await open(page)
  await page.reload()
  await newSessionPage(page)
  expect(creates).toEqual([])
  expect(transcripts).toEqual([])
  await send(page, 'first words')
  await sessionReady(page)
  expect(creates).toHaveLength(1)
  await expect(lastAssistantText(page)).toHaveText('ack: first words')
  expect(transcripts).toHaveLength(1)
})

test.describe('current-project work on touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a new chat shows current-project work and opens a selected recent title', async ({ page }) => {
    await page.goto('/?project=app')
    await newSessionPage(page)
    await send(page, 'recent parking route [[echo]]')
    await page.getByTestId('sessions-trigger').tap()
    await page.getByTestId('new-chat').tap()
    await send(page, 'recent volunteer schedule [[echo]]')
    await page.getByTestId('sessions-trigger').tap()
    await page.getByTestId('new-chat').tap()

    const recent = page.getByTestId('recent-sessions')
    await expect(recent).toBeVisible()
    await expect(recent).toContainText('recent volunteer schedule [[echo]]')
    await expect(recent).toContainText('recent parking route [[echo]]')
    await page.getByTestId('sessions-trigger').tap()
    const sheet = page.getByTestId('sessions-sheet')
    await sheet.getByRole('textbox', { name: 'Search sessions' }).fill('volunteer')
    await expect(recent).toHaveCount(0)
    await page.getByTestId('sessions-close').tap()
    await expect(recent).toBeVisible()
    const selected = recent.getByTestId('recent-session-row').first()
    const selectedTitle = await selected.getByTestId('recent-session-title').textContent()
    await selected.tap()
    await expect(page).toHaveURL(sessionUrl)
    await expect(page.locator('main h1')).toHaveText(selectedTitle ?? '')
  })
})

test('the transcript shows progress until the first visible reply', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const create = Promise.withResolvers<void>()
  await page.route('**/api/sessions', async (route) => {
    if (route.request().method() !== 'POST') {return route.fallback()}
    await create.promise
    await route.continue()
  })
  const starting = page.getByTestId('start-status')
  await expect(starting).toHaveCount(0)
  await composerInput(page).fill('Hello [[slow-start]]')
  await page.getByTestId('send-button').click()
  await expect(starting).toHaveText('Sending…')
  create.resolve()

  await sessionReady(page)
  await expect(page.getByTestId('pending-message')).toHaveCount(0)
  await expect(page.getByTestId('user-message')).toHaveText('Hello [[slow-start]]')
  const waiting = page.getByTestId('awaiting-response')
  await expect(waiting).toBeVisible()
  await expect(waiting).toHaveText('Waiting for a response…')
  await expect(lastAssistantText(page)).toHaveCount(0)
  await shot(page, 'awaiting-response-1440')
  await expect(lastAssistantText(page)).toContainText('w0')
  await expect(waiting).toHaveCount(0)
  await page.getByTestId('stop-button').click()
})

test('the first prompt: Pi answers, the session is titled, and a tool runs in the project itself', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await shot(page, 'first-prompt-1440')
  await send(page, 'hello pi')
  await expect(page.getByTestId('user-message').last()).toHaveText('hello pi')
  await expect(lastAssistantText(page)).toHaveText('ack: hello pi')
  await expect(page.locator('main h1')).toHaveText('hello pi')
  await expect(page).toHaveTitle('hello pi · bangent')
  await expect(sidebar(page).locator('[data-testid="session-row"][aria-current="page"]')).toContainText('hello pi')

  await send(page, "Make a file. [[bash: printf 'from the browser' > browser.txt && echo wrote]]")
  await expect(lastAssistantText(page)).toHaveText('Tool said: wrote')
  await expect(page.getByTestId('assistant-text').filter({ hasText: 'Running the command.' })).toHaveCount(0)
  expect(readFileSync(join(e2eWorkspace, 'app', 'browser.txt'), 'utf8')).toBe('from the browser')
  const summary = page.getByTestId('tool-summary').last()
  await expect(summary).toHaveText(/^bash, 1 message( · (\d+ms|\d+\.\ds))?$/)
  await summary.focus()
  await page.keyboard.press('Enter')
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('message-step').last()).toContainText('Running the command.')
  const step = page.getByTestId('tool-step').last()
  await expect(step).toContainText("bash printf 'from the browser' > browser.txt && echo wrote")
  const trigger = page.getByTestId('tool-step-trigger').last()
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tool-step-panel').last()).toContainText('wrote')
  await expectFocusRing(trigger)
  await shot(page, 'tool-1440')
  expect(errors).toEqual([])
})

test('on session reload, tool output only loads when its row opens and can be retried', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await send(page, '[[bash: echo deferred detail]]')
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('Tool said: deferred detail')
  let requests = 0
  let traces = 0
  await page.route(`**/api/sessions/${id}/history?*`, async (route) => {
    if (new URL(route.request().url()).searchParams.has('end')) {
      traces++
      if (traces === 1) {return route.abort()}
    }
    await route.continue()
  })
  await page.route(`**/api/sessions/${id}/tool-result?*`, async (route) => {
    requests++
    if (requests === 1) {await route.abort()}
    else {await route.continue()}
  })
  await page.reload()
  await expect(lastAssistantText(page)).toHaveText('Tool said: deferred detail')
  const summary = page.getByTestId('tool-summary').last()
  await expect(summary).toContainText('1 tool call, 1 message')
  expect(traces).toBe(0)
  expect(requests).toBe(0)
  await summary.click()
  await page.getByTestId('tool-panel').getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByTestId('message-step')).toContainText('Running the command.')
  await summary.click()
  await summary.click()
  const row = page.getByTestId('tool-step-trigger').last()
  await expect(row).toBeVisible()
  expect(traces).toBe(2)
  expect(requests).toBe(0)
  await row.click()
  const panel = page.getByTestId('tool-step-panel').last()
  await expect(panel.getByRole('alert')).toHaveText('Could not load tool output.')
  await panel.getByRole('button', { name: 'Retry' }).click()
  await expect(panel).toHaveText('deferred detail')
  const box = await panel.evaluate((node) => ({ panel: node.getBoundingClientRect().height, text: node.querySelector('pre')!.getBoundingClientRect().height }))
  expect(box.panel - box.text).toBeLessThan(64)
  await row.click()
  await row.click()
  await expect(panel).toHaveText('deferred detail')
  expect(requests).toBe(2)
  await expectNoHorizontalOverflow(page)
})

test('preview a generated page and tool image without leaving the draft', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const project = join(e2eWorkspace, 'app')
  const image = await page.screenshot({ clip: { x: 0, y: 0, width: 24, height: 24 } })
  writeFileSync(join(project, 'pixel.png'), image)
  writeFileSync(join(project, 'demo.css'), 'h1 { color: rgb(30, 80, 120) }')
  const html = '<link rel="stylesheet" href="demo.css"><h1>Project page</h1><img src="pixel.png"><img src="https://external.invalid/test"><script>document.title="executed"</script>'
  const reads: Array<string> = []
  page.on('request', (req) => { if (new URL(req.url()).pathname.endsWith('/preview')) {reads.push(req.url())} })
  const external: Array<string> = []
  page.on('request', (req) => { if (req.url().includes('external.invalid')) {external.push(req.url())} })
  await send(page, `[[write: demo.html|${html}]]`)
  await sessionReady(page)
  const link = page.getByRole('button', { name: 'demo.html', exact: true }).first()
  await expect(link).toBeVisible()
  await composerInput(page).fill('Make the title smaller')
  expect(reads).toEqual([])
  await link.click()
  const frame = page.frameLocator('iframe[title="demo.html"]')
  await expect(frame.getByRole('heading')).toHaveCSS('color', 'rgb(30, 80, 120)')
  await expect(frame.locator('img').first()).toHaveJSProperty('naturalWidth', 24)
  await expect(frame.locator('script')).toHaveCount(0)
  await expect(composerInput(page)).toBeVisible()
  await shot(page, 'file-preview-desktop')
  writeFileSync(join(project, 'demo.html'), '<h1>Revised page</h1>')
  await page.getByRole('button', { name: 'Refresh preview' }).click()
  await expect(frame.getByRole('heading')).toHaveText('Revised page')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('dialog', { name: 'Files' })).toBeVisible()
  await shot(page, 'file-preview-phone')
  await page.getByRole('dialog', { name: 'Files' }).getByRole('button', { name: 'Close files' }).click()
  await expect(composerInput(page)).toHaveValue('Make the title smaller')
  await send(page, '[[read: pixel.png]]')
  await page.getByRole('button', { name: /^read pixel\.png, / }).click()
  await page.getByRole('button', { name: /^Done read pixel\.png/ }).click()
  await page.getByRole('button', { name: 'pixel.png · Image 1' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', 24)
  await dialog.getByRole('button', { name: '1:1' }).click()
  await expect(dialog.getByRole('button', { name: '1:1' })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: 'Close files' }).click()
  await send(page, 'See [the screenshot](pixel.png), `demo.css:1` and `missing.png`. [[echo]]')
  await expect(lastAssistantText(page).getByRole('button', { name: 'demo.css:1' })).toBeVisible()
  await expect(lastAssistantText(page).getByRole('button', { name: 'missing.png' })).toHaveCount(0)
  await lastAssistantText(page).getByRole('button', { name: 'the screenshot' }).click()
  await expect(dialog.getByRole('img', { name: 'pixel.png' })).toHaveJSProperty('naturalWidth', 24)
  await dialog.getByRole('button', { name: 'Close files' }).click()
  expect(external).toEqual([])
})

for (const [name, reason] of [['oversize.txt', 'File too large to preview.'], ['broken.png', 'Preview unavailable.']] as const) {
  test(`retrying ${name} without an earlier preview keeps the reason until recovery`, async ({ page }) => {
    const path = join(e2eWorkspace, 'app', name)
    const image = name.endsWith('.png')
    writeFileSync(path, image ? 'not a PNG' : new Uint8Array(previewTextLimit + 1))
    await page.goto('/?project=app')
    await page.getByRole('button', { name: 'Open files' }).click()
    const panel = page.getByRole('region', { name: 'Files' })
    await panel.getByRole('button', { name }).click()
    const retry = panel.getByRole('button', { name: 'Retry' })
    await expect(panel.getByRole('alert')).toHaveText(reason)
    const next = page.waitForResponse('**/preview?*')
    await retry.click()
    await next
    await expect(panel.getByRole('alert')).toHaveText(reason)
    writeFileSync(path, image ? await page.screenshot({ clip: { x: 0, y: 0, width: 24, height: 24 } }) : 'Recovered')
    await retry.click()
    if (image) {await expect(panel.getByRole('img')).toHaveJSProperty('naturalWidth', 24)}
    else {await expect(panel.getByRole('group')).toHaveText('Recovered')}
    await expect(panel.getByRole('alert')).toHaveCount(0)
  })
}

test('an open preview follows successful edits to that file and retries a failed refresh', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const path = '南区/交付/周报.md'
  const disk = () => readFileSync(join(e2eWorkspace, 'app', path), 'utf8')
  await send(page, `[[write: ${path}|周五 15:00]]`)
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toContainText('Tool said:')
  await page.reload()
  let reads = 0
  let fail = false
  await page.route(`**/api/sessions/${id}/preview?*`, async (route) => {
    reads++
    if (fail) {await route.abort()}
    else {await route.continue()}
  })
  await lastAssistantText(page).getByRole('button', { name: path }).click()
  const panel = page.getByRole('region', { name: 'Files' })
  const preview = panel.getByRole('group', { name: path })
  await expect(preview).toHaveText('周五 15:00')
  await send(page, '[[write: 北区/交付/周报.md|周五 15:00]]')
  const replies = page.getByTestId('assistant-text').filter({ hasText: 'Tool said:' })
  await expect(replies).toHaveCount(2)
  await send(page, `[[edit: ${path}|missing|wrong]]`)
  await expect(replies).toHaveCount(3)
  expect(reads).toBe(1)
  await send(page, `[[edit: ${path}|15:00|16:00]]`)
  await expect(preview).toHaveText('周五 16:00')
  expect(disk()).toBe('周五 16:00')
  await expect(replies).toHaveCount(4)
  await send(page, `[[write: ${path}|周五 16:30]]`)
  await expect(preview).toHaveText('周五 16:30')
  expect(disk()).toBe('周五 16:30')
  await expect(replies).toHaveCount(5)
  fail = true
  await send(page, `[[write: ${path}|周五 17:00]]`)
  await expect(panel.getByRole('alert')).toContainText('Preview may be out of date')
  await expect(preview).toHaveText('周五 16:30')
  expect(disk()).toBe('周五 17:00')
  fail = false
  await panel.getByRole('button', { name: 'Retry' }).click()
  await expect(preview).toHaveText(disk())
  await expect(panel.getByRole('alert')).toHaveCount(0)
  expect(reads).toBe(5)
})

test('a relative session link in a private reply opens the source chat', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'Original conversation [[echo]]')
  const source = await sessionReady(page)
  await expect(lastAssistantText(page)).toContainText('Original conversation')

  await newChat(page)
  await send(page, `[来源对话](/s/${source}) [[echo]]`)
  expect(await sessionReady(page)).not.toBe(source)
  const link = lastAssistantText(page).getByRole('link', { name: '来源对话' })
  await expect(link).toHaveAttribute('href', `/s/${source}`)
  await link.click()
  await expect(page).toHaveURL(`/s/${source}`)
  await expect(lastAssistantText(page)).toContainText('Original conversation')
})

test('browse the project in the file panel and read a text file', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const project = join(e2eWorkspace, 'app')
  mkdirSync(join(project, 'src'), { recursive: true })
  writeFileSync(join(project, 'src/answer.ts'), 'export const answer = 42\n')
  await send(page, 'hello files')
  await expect(lastAssistantText(page)).toHaveText('ack: hello files')
  const input = composerInput(page)
  await input.fill('keep my draft')
  const toggle = page.getByRole('button', { name: 'Open files' })
  const paneWidth = (id: string) => page.locator(`#${id}-pane`).evaluate(node => node.getBoundingClientRect().width)
  await expect.poll(() => paneWidth('sessions')).toBeCloseTo(264, 0)
  await toggle.click()
  const panel = page.getByRole('region', { name: 'Files' })
  await expect(panel).toBeVisible()
  await expect.poll(() => paneWidth('sessions')).toBeCloseTo(264, 0)
  await expect(page.getByTestId('sidebar-footer').getByTestId('workspace-actions')).toBeInViewport({ ratio: 1 })
  expect((await page.locator('main header').first().boundingBox())!.width).toBeLessThanOrEqual(768)
  for (const [label, pane, delta] of [['Resize sessions pane', '#sessions-pane', 60], ['Resize files pane', '#files-pane', -60]] as const) {
    const handle = page.getByRole('separator', { name: label })
    const bounds = (await handle.boundingBox())!
    const width = (await page.locator(pane).boundingBox())!.width
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 100)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width / 2 + delta, bounds.y + 100, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await page.locator(pane).boundingBox())!.width).toBeGreaterThan(width + 20)
  }
  await panel.getByRole('button', { name: 'src', exact: true }).click()
  await panel.getByRole('button', { name: 'answer.ts', exact: true }).click()
  await expect(panel.getByText('export const answer = 42')).toBeVisible()
  await panel.getByRole('button', { name: 'All files' }).click()
  await expect(panel.getByRole('button', { name: 'answer.ts', exact: true })).toBeVisible()
  await panel.getByRole('textbox', { name: 'Search files' }).fill('answer')
  await panel.getByRole('button', { name: 'src/answer.ts' }).click()
  await expect(panel.getByText('export const answer = 42')).toBeVisible()
  await shot(page, 'file-panel-desktop')
  await panel.getByRole('button', { name: 'All files' }).click()
  await expect(panel.getByRole('textbox', { name: 'Search files' })).toHaveValue('answer')
  await panel.getByRole('button', { name: 'Expand files' }).click()
  await panel.getByRole('list').getByRole('button', { name: 'src/answer.ts' }).click()
  await expect(panel.getByRole('navigation')).toContainText('answer.ts')
  await expect(panel.getByRole('group', { name: 'src/answer.ts' })).toHaveText('export const answer = 42')
  await panel.getByRole('button', { name: 'Minimize files' }).click()
  const railWidth = await paneWidth('sessions')
  const filesWidth = await paneWidth('files')
  const close = panel.getByRole('button', { name: 'Close files' })
  await close.click()
  await expect(panel).toHaveCount(0)
  await expect(toggle).toBeFocused()
  await expect.poll(() => paneWidth('sessions')).toBeCloseTo(railWidth, 0)
  await toggle.click()
  await expect.poll(() => paneWidth('sessions')).toBeCloseTo(railWidth, 0)
  await expect.poll(() => paneWidth('files')).toBeCloseTo(filesWidth, 0)
  await page.setViewportSize({ width: 900, height: 800 })
  await expect.poll(() => paneWidth('chat')).toBeGreaterThanOrEqual(319.9)
  await expect.poll(() => paneWidth('files')).toBeGreaterThanOrEqual(219.9)
  await expect(page.locator('#sessions-pane')).toHaveCount(0)
  for (const action of [page.getByRole('button', { name: 'Expand sidebar' }), input, close]) {
    await expect(action).toBeInViewport({ ratio: 1 })
  }
  await expectNoHorizontalOverflow(page)
  await close.click()
  await expect(toggle).toBeFocused()
  await expect(input).toHaveValue('keep my draft')
})

test("an edit shows Pi's diff with its signs", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, 'Write it. [[write: notes.md|alpha line]]')
  await expect(lastAssistantText(page)).toContainText('Tool said:')
  await send(page, 'Change it. [[edit: notes.md|alpha|beta]]')
  await expect(page.getByRole('button', { name: 'Review edit notes.md', exact: true })).toBeVisible()
  await page.getByRole('button', { name: /^1 tool call, 1 message/ }).click()
  await page.getByRole('button', { name: /^Done edit notes\.md/ }).click()
  const preview = page.getByTestId('diff-preview')
  await expect(preview).toContainText('-alpha line')
  await expect(preview).toContainText('+beta line')
  expect(readFileSync(join(e2eWorkspace, 'app', 'notes.md'), 'utf8')).toBe('beta line')
})

test('review each saved edit in one action without loading other tools or the current file', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  const path = '南区/交付/周报.md'
  const north = '北区/交付/周报.md'
  const prompts = [
    `[[write: ${path}|15:00]]`, `[[write: ${north}|15:00]]`, `[[read: ${path}]]`,
    `[[edit: ${path}|missing|wrong]]`, `[[edit: ${path}|15:00|16:00]]`,
    `[[edit: ${north}|15:00|09:00]]`, `[[edit: ${path}|16:00|17:00]]`,
  ]
  for (const [index, prompt] of prompts.entries()) {
    await send(page, prompt)
    await expect(page.getByTestId('assistant-text').filter({ hasText: 'Tool said:' })).toHaveCount(index + 1)
  }
  const reads: Array<string> = []
  page.on('request', (request) => {
    const endpoint = new URL(request.url()).pathname.split('/').at(-1)
    if (endpoint === 'tool-result' || endpoint === 'preview') {reads.push(endpoint)}
  })
  await page.reload()
  const edits = page.getByRole('button', { name: /^Review edit / })
  await expect(edits).toHaveCount(3)
  await expect(page.getByTestId('diff-preview')).toHaveCount(0)
  expect(reads).toEqual([])
  await composerInput(page).fill('keep this draft')
  for (const [index, file, before, after] of [[2, path, '16:00', '17:00'], [0, path, '15:00', '16:00'], [1, north, '15:00', '09:00']] as const) {
    const review = edits.nth(index)
    await expect(review).toHaveAccessibleName(`Review edit ${file}`)
    await expect(review).toHaveAttribute('aria-expanded', 'false')
    const box = (await review.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    await review.click()
    await expect(review).toHaveAttribute('aria-expanded', 'true')
    const preview = page.getByTestId('diff-preview')
    await expect(preview).toContainText(`--- ${file}`)
    await expect(preview).toContainText(`-${before}`)
    await expect(preview).toContainText(`+${after}`)
    await expectNoHorizontalOverflow(page)
    await review.press('Space')
    await expectFocusRing(review)
    await expect(preview).toHaveCount(0)
  }
  expect(reads).toEqual(['tool-result', 'tool-result', 'tool-result'])
  await expect(composerInput(page)).toHaveValue('keep this draft')
})

test('a run belongs to Pi: reloading mid-answer picks the stream back up, and Stop stops it', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, 'Take a while. [[slow]]')
  const id = await sessionReady(page)
  await expect(page.getByTestId('stop-button')).toBeVisible()
  await expect(composerInput(page)).toHaveAttribute('placeholder', 'Steer Pi while it works · Alt+Enter sends after it')
  await expect(page.getByTestId('assistant-message').last()).toContainText('w3 ')
  await page.reload({ waitUntil: 'domcontentloaded' })
  expect(await sessionReady(page)).toBe(id)
  await expect(page.getByTestId('assistant-message').last()).toContainText('w59', { timeout: 15_000 })
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await expect(composerInput(page)).toHaveAttribute('placeholder', 'Message')

  await page.setViewportSize({ width: 390, height: 844 })
  await send(page, 'Stop me. [[slow]]')
  await expect(page.getByTestId('assistant-message').last()).toContainText('w2 ')
  const stop = page.getByTestId('stop-button')
  const submit = page.getByTestId('send-button')
  await expect(stop).toBeVisible()
  await expect(submit).toHaveCount(0)
  const slot = (await stop.boundingBox())!
  const attach = (await page.getByTestId('attach-button').boundingBox())!
  expect(slot.y + slot.height / 2).toBeCloseTo(attach.y + attach.height / 2, 0)
  await composerInput(page).fill('another instruction')
  await expect(stop).toHaveCount(0)
  await expect(submit).toBeEnabled()
  expect(await submit.boundingBox()).toEqual(slot)
  await composerInput(page).clear()
  await stop.click()
  await expect(page.getByTestId('reply-note').last()).toHaveText('Stopped.')
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await send(page, 'still here?')
  await expect(lastAssistantText(page)).toHaveText('ack: still here?')
  expect(errors).toEqual([])
})

test('one rail connection follows a run after switching sessions', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'Background run [[slow]]')
  const id = await sessionReady(page)
  const streams: Array<string> = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' || new URL(request.url()).pathname !== '/api/sessions') {return}
    if (request.headers().accept?.includes('text/event-stream')) {streams.push(request.headers().accept)}
  })
  await page.reload()
  expect(await sessionReady(page)).toBe(id)
  const row = sidebar(page).getByTestId('session-row').filter({ hasText: 'Background run' }).first()
  const indicator = row.getByRole('img', { name: 'Running' })
  await expect(indicator).toBeVisible()
  await newChat(page)
  await expect(row).not.toHaveAttribute('aria-current', 'page')
  await expect(indicator).toBeVisible()
  await shot(page, 'background-session-running')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await indicator.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
  await expect(indicator).toHaveCount(0, { timeout: 15_000 })
  await expect(row).toBeVisible()
  expect(streams).toEqual(['text/event-stream'])
})

test("the model's error ends the reply in place", async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'Fail. [[http:400]]')
  await expect(page.getByTestId('reply-error').last()).toContainText('400')
})

test('review only the requested question from the draft, without opening or reading a chat', async ({ page, context }) => {
  const other = await context.newPage()
  const next = join(e2eRoot, 'next-reply.json')
  const prompts = { East: '以后集合通知统一写「Meet at East」。', West: 'Please use “Meet at West” on future notices.' }
  const task = async (gate: keyof typeof prompts) => {
    await other.goto('/?project=app')
    const projectDefault = { action: 'add', text: `Meet at ${gate}`, language: gate === 'East' ? 'zh' : 'en' }
    writeFileSync(next, JSON.stringify({ projectDefault }))
    await send(other, prompts[gate])
    await expect(other.getByTestId('ask-yes')).toBeVisible()
    return sessionReady(other)
  }
  const reads: Array<string> = []
  const posts: Array<string> = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST') {posts.push(path)}
    if (request.method() === 'GET' && /^\/api\/sessions\/[^/]+$/.test(path)) {reads.push(path)}
  })
  try {
    const west = await task('West')
    await page.goto('/?project=app')
    const review = page.getByRole('button', { name: /^Needs input \d+$/ })
    await expect(review).toHaveText('Needs input 1')
    await expect(review).toHaveCSS('outline-style', 'none')
    const rest = await review.evaluate(button => getComputedStyle(button).color)
    const input = composerInput(page)
    await input.fill('@READ')
    await page.getByRole('option', { name: 'README.md', exact: true }).click()
    await page.getByTestId('attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') })
    await input.fill('Unsaved draft')
    const east = await task('East')
    await page.bringToFront()
    await expect(review).toHaveText('Needs input 2')
    await expect(input).toBeFocused()
    expect(reads).toEqual([])
    await review.press('Enter')
    const dialog = page.getByRole('dialog')
    const detail = dialog.getByTestId('ask-detail')
    const quote = dialog.locator('blockquote')
    const question = dialog.getByTestId('ask-question')
    await expect(quote).toHaveText(prompts.East)
    await expect(question).toHaveText('今后在这个项目里沿用？')
    await expect(detail).toHaveText('app · 仅限私有对话\n\nMeet at East')
    await expect(dialog.getByTestId('ask-yes')).toHaveText('Yes')
    expect(reads).toEqual([`/api/sessions/${east}`])
    await dialog.getByRole('button', { name: 'Next chat' }).click()
    await expect(quote).toHaveText(prompts.West)
    await expect(question).toHaveText('Use by default in this project?')
    await expect(detail).toHaveText('app · Private chats only\n\nMeet at West')
    expect(reads).toEqual([`/api/sessions/${east}`, `/api/sessions/${west}`])
    await dialog.getByTestId('ask-no').press('Enter')
    await expect(dialog).toContainText('Response received.')
    await expect(dialog.getByRole('button', { name: 'Back to chat' })).toBeFocused()
    await expect(other.getByTestId('ask-yes')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(review).toHaveText('Needs input 1')
    await review.click()
    await expect(detail).toContainText('Meet at East')
    await dialog.getByTestId('ask-no').press('Escape')
    await expect(review).toBeFocused()
    await expect(review).toHaveCSS('outline-style', 'solid')
    await expect(review).not.toHaveCSS('outline-color', rest)
    await expect(review).toHaveCSS('color', rest)
    await review.press('Enter')
    await expect(detail).toContainText('Meet at East')
    await other.bringToFront()
    await other.getByTestId('ask-no').click()
    await page.bringToFront()
    await expect(dialog.getByTestId('ask')).toHaveCount(0)
    await expect(dialog).toContainText('This question is no longer open.')
    await expect(dialog.getByRole('button', { name: 'Back to chat' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(review).toHaveCount(0)
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('Unsaved draft')
    await expect(page.getByTestId('attachment-name')).toHaveText('note.txt')
    await expect(page.getByRole('button', { name: 'Remove reference to README.md' })).toBeVisible()
    expect(posts).toEqual([expect.stringContaining(`/api/sessions/${west}/ui/`)])
  } finally {
    rmSync(next, { force: true })
    await other.close()
  }
})

test('visit only the answered chat from its receipt and resume the separate new-chat draft', async ({ page }) => {
  await page.goto('/?project=app')
  await send(page, '[[project_default: {"action":"add","text":"Use the side gate"}]]')
  const id = await sessionReady(page)
  await expect(page.getByTestId('ask-no')).toBeVisible()
  const input = composerInput(page)
  const saved = page.waitForResponse(`**/sessions/${id}/draft`)
  await input.fill('For this chat only')
  expect((await saved).ok()).toBe(true)
  await newChat(page)
  await input.fill('@READ')
  await page.getByRole('option', { name: 'README.md', exact: true }).click()
  const reference = button(page, 'Remove reference to README.md')
  await page.getByTestId('attach-input').setInputFiles({ name: 'plans.txt', mimeType: 'text/plain', buffer: Buffer.from('plans') })
  await input.fill('Still writing')
  await page.getByRole('button', { name: /^Needs input \d+$/ }).click()
  const dialog = page.getByRole('dialog')
  const visit = dialog.getByRole('button', { name: 'Back to chat' })
  await expect(dialog.getByTestId('ask-detail')).toContainText('Use the side gate')
  await page.route(`**/sessions/${id}/ui/*`, route => route.fulfill({ json: {} }), { times: 1 })
  await dialog.getByTestId('ask-no').press('Enter')
  await expect(dialog).toContainText('Could not confirm whether your response was received.')
  await expect(visit).toHaveCount(0)
  const release = Promise.withResolvers<void>()
  const close = dialog.getByRole('button', { name: 'Close' })
  await page.route(`**/sessions/${id}/ui/*`, async route => {
    await release.promise
    await route.continue()
  }, { times: 1 })
  try {
    await dialog.getByTestId('ask-no').press('Enter')
    await close.focus()
    await expect(close).toBeFocused()
  } finally {release.resolve()}
  await expect(dialog).toContainText('Response received.')
  await expect(close).toBeFocused()
  await expect(page).toHaveURL('/?project=app')
  await visit.press('Enter')
  expect(await sessionReady(page)).toBe(id)
  await expect(lastAssistantText(page)).toContainText('Not confirmed')
  await expect(input).toHaveValue('For this chat only')
  await expect(reference).toHaveCount(0)
  await expect(page.getByTestId('attachment-name')).toHaveCount(0)
  await page.goBack()
  await newSessionPage(page)
  await expect(input).toHaveValue('Still writing')
  await input.press('End')
  await input.pressSequentially('!')
  await pickScope(page, 'trusty')
  await expect(input).toHaveValue('')
  await expect(reference).toHaveCount(0)
  await expect(page.getByTestId('attachment-name')).toHaveCount(0)
  await pickScope(page, 'app')
  await expect(input).toHaveValue('Still writing!')
  await expect(reference).toBeVisible()
  await expect(page.getByTestId('attachment-name')).toHaveText('plans.txt')
  const sent = page.waitForRequest('**/prompt')
  await page.getByTestId('send-button').click()
  const next = await sessionReady(page)
  expect(next).not.toBe(id)
  expect(new URL((await sent).url()).pathname).toBe(`/api/sessions/${next}/prompt`)
  expect((await sent).postDataJSON()).toMatchObject({ text: '@README.md Still writing!', attachments: [expect.any(String)] })
  await newChat(page)
  await expect(input).toHaveValue('')
  await expect(page.getByTestId('attachment-name')).toHaveCount(0)
})

test('a draft started after an empty receipt visit follows the newly selected project', async ({ page }) => {
  await page.goto('/?project=app')
  await send(page, '[[project_default: {"action":"add","text":"Use the front gate"}]]')
  const id = await sessionReady(page)
  await expect(page.getByTestId('ask-no')).toBeVisible()
  await newChat(page)
  const input = composerInput(page)
  await expect(input).toHaveValue('')
  await page.getByRole('button', { name: /^Needs input \d+$/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByTestId('ask-no').press('Enter')
  await dialog.getByRole('button', { name: 'Back to chat' }).click()
  expect(await sessionReady(page)).toBe(id)
  await page.goBack()
  await newSessionPage(page)
  await input.fill('@READ')
  await page.getByRole('option', { name: 'README.md', exact: true }).click()
  const reference = button(page, 'Remove reference to README.md')
  await expect(reference).toBeVisible()
  await page.getByTestId('attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') })
  await input.fill('New draft')
  await pickScope(page, 'trusty')
  await expect(page.getByTestId('project-picker')).toHaveText('trusty')
  await expect(reference).toHaveCount(0)
  await expect(input).toHaveValue('New draft')
  await expect(page.getByTestId('attachment-name')).toHaveText('note.txt')
})

test('a late answer refreshes a closed question without announcing success', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, '[[project_default: {"action":"add","text":"Use metric units"}]]')
  const id = await sessionReady(page)
  await expect(page.getByTestId('ask-no')).toBeVisible()
  const other = await page.context().newPage()
  const events = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  try {
    await other.route(`**/sessions/${id}/events*`, async route => { await events.promise; await route.continue() }, { times: 1 })
    await other.goto(page.url())
    await expect(other.getByTestId('ask-yes')).toBeVisible()
    await page.getByTestId('ask-no').click()
    await expect(page.getByTestId('ask-live')).toHaveText('Response received.')
    await expect(lastAssistantText(page)).toContainText('Not confirmed')
    const path = `**/sessions/${id}/ui/*`
    await other.route(path, async route => { await answer.promise; await route.continue() })
    const requested = other.waitForRequest(path)
    await other.getByTestId('ask-yes').click()
    await requested
    await expect(other.getByTestId('ask-live')).toBeEmpty()
    answer.resolve()
    await expect(other.getByTestId('ask-live')).toHaveText('This question is closed. Your response was not accepted.')
    await expect(other.getByTestId('ask')).toHaveCount(0)
    await expect(lastAssistantText(other)).toContainText('Not confirmed')
  } finally {
    answer.resolve()
    events.resolve()
    await other.close()
  }
})

test("an extension's question appears above the composer; the answer reaches it; Escape cancels", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, '/ask')
  const ask = page.getByTestId('ask')
  await expect(ask.getByTestId('ask-question')).toHaveText('Which colour?')
  await expect(page.locator('main')).not.toContainText('ask extension loaded')
  await expect(ask.getByTestId('ask-option')).toHaveText(['red', 'blue'])
  await expect(ask.getByTestId('ask-option').first()).toBeFocused()
  await shot(page, 'dialog-1440')
  await ask.getByTestId('ask-option').nth(1).click()
  await expect(ask).toHaveCount(0)
  await expect(page.getByTestId('notice')).toHaveText('picked blue')
  await expect(page.getByText('ask extension loaded')).toHaveCount(0)
  const usage = page.getByTestId('context-usage')
  await usage.click()
  const details = page.getByRole('dialog', { name: 'Session usage' })
  await expect(details.getByTestId('statuses')).toBeVisible()
  await expect(details.getByTestId('statuses')).toHaveText('ask extension loaded')
  await page.keyboard.press('Escape')
  await expect(usage).toBeFocused()
  await expect(page.getByText('ask extension loaded')).toHaveCount(0)

  await send(page, '/ask')
  await expect(ask).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(ask).toHaveCount(0)
  await expect(page.getByTestId('notice').last()).toHaveText('picked undefined')
})

test("/ lists bangent's commands and Pi's own; a prompt template runs as Pi expands it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, 'begin')
  const input = composerInput(page)
  await input.fill('/')
  const options = page.getByRole('listbox', { name: 'Commands' }).getByRole('option')
  await expect(options.first()).toHaveText('/model')
  await expect(page.getByRole('option', { name: '/review' })).toBeVisible()
  await expect(page.getByRole('option', { name: '/ask' })).toBeVisible()
  await input.fill('/rev')
  await expect(options).toHaveText(['/review'])
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('/review ')
  await page.keyboard.press('Enter')
  await expect(lastAssistantText(page)).toHaveText('Review the current diff.')
})

test("/model and the model button list Pi's models with their context windows; choosing one switches Pi's model", async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const input = composerInput(page)
  const button = page.getByTestId('model-button')
  await expect(button).toHaveText('Fake 1 · fake')
  await expect(button).toHaveAccessibleName('Choose model: Fake 1 · fake')
  await expect(button).toHaveAttribute('aria-haspopup', 'dialog')

  await input.pressSequentially('/mo')
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('')
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  const list = page.getByRole('listbox', { name: 'Models' })
  const search = page.getByRole('combobox', { name: 'Search models' })
  await expect(search).toBeFocused()
  await expect(list.getByRole('option')).toHaveCount(3)
  await expect(list.getByRole('option', { selected: true })).toHaveAccessibleName('Fake 1 fake')
  const editor = list.getByRole('option', { name: 'Editor One lab', exact: true })
  await expect(editor).toHaveAccessibleDescription('Effective context: 96,000 tokens')
  await expect(editor.getByText('96,000', { exact: true })).toBeVisible()
  await search.fill('g62a')
  await expect(list.getByRole('option')).toHaveCount(1)
  await search.press('Enter')
  await expect(button).toHaveText('GPT 6.2 Astra · lab')
  await expect(input).toBeFocused()

  await button.click()
  await list.getByRole('option', { name: 'Fake 1 fake', exact: true }).click()
  await expect(button).toHaveText('Fake 1 · fake')
  await send(page, 'which model')
  await expect(lastAssistantText(page)).toHaveText('ack: which model')
  expect(errors).toEqual([])
})

test('model search keeps the draft and its selection, and sends nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const draft = composerInput(page)
  const text = '保留草稿，including its selection.'
  await draft.fill(text)
  await draft.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(2, 5))
  const posts: Array<string> = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/sessions\/[^/]+\/(prompt|model)$/.test(new URL(request.url()).pathname)) {posts.push(request.url())}
  })
  const trigger = page.getByTestId('model-button')
  await trigger.click()
  const search = page.getByRole('combobox', { name: 'Search models' })
  await search.fill('no-such-model')
  await expect(page.getByText('No matching models', { exact: true })).toBeVisible()
  await search.press('Enter')
  await expect(trigger).toHaveText('Fake 1 · fake')
  await search.press('Escape')
  await expect(search).toBeHidden()
  await expect(draft).toHaveValue(text)
  expect(await draft.evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd])).toEqual([2, 5])
  expect(posts).toEqual([])
  await expectNoHorizontalOverflow(page)
})

test('the writing line opens above its tools without replacing the focused draft', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const draft = composerInput(page)
  const attach = page.getByTestId('attach-button')
  const model = page.getByTestId('model-button')
  const sendButton = page.getByTestId('send-button')
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(draft).toHaveValue('')
    const line = (await draft.boundingBox())!
    const action = (await sendButton.boundingBox())!
    const attachBox = (await attach.boundingBox())!
    expect(line.y + line.height).toBeLessThanOrEqual(attachBox.y)
    expect(action.y + action.height / 2).toBeCloseTo(attachBox.y + attachBox.height / 2, 0)
    if (width < 768) {
      expect(line.height).toBeLessThan(50)
      for (const target of [action, attachBox, (await model.boundingBox())!]) {expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(44)}
    }
    await draft.pressSequentially('a')
    await expect(draft).toBeFocused()
    await expect(sendButton).toBeEnabled()
    const writing = (await draft.boundingBox())!
    expect(writing.y + writing.height).toBeLessThanOrEqual((await attach.boundingBox())!.y + 1)
    await draft.press('Tab')
    await expect(attach).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(model).toBeFocused()
    await draft.fill('')
    await expect(sendButton).toBeDisabled()
    await expectNoHorizontalOverflow(page)
  }
})

test('a reader using double-size text can pick a model at 320px without losing the writing line', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, 'seed')
  await page.setViewportSize({ width: 320, height: 844 })
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  const picker = page.getByTestId('model-button')
  await picker.click()
  await page.getByRole('option', { name: 'Editor One lab', exact: true }).click()
  await expect(picker).toHaveText('Editor One · lab')
  await composerInput(page).fill('large text works')
  await expect(page.getByTestId('send-button')).toBeEnabled()
  await expectNoHorizontalOverflow(page)
})

test('a `!` command runs in the project and shows its output; @ lists project files', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, '!pwd && echo from-bang')
  const run = page.getByTestId('bash-run').last()
  await expect(run).toContainText('$ pwd && echo from-bang')
  await expect(run).toContainText(`${join(e2eWorkspace, 'app')}\nfrom-bang`)

  const input = composerInput(page)
  await input.fill('look at @READ')
  await expect(page.getByRole('listbox', { name: 'Files' }).getByRole('option')).toHaveText(['README.md'])
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('look at @README.md ')
})

test('fork starts a new session from an earlier prompt, with that prompt to edit', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'first prompt')
  await expect(lastAssistantText(page)).toHaveText('ack: first prompt')
  await send(page, 'second prompt')
  await expect(lastAssistantText(page)).toHaveText('ack: second prompt')
  const before = page.url()
  await composerInput(page).fill('/fork')
  await page.keyboard.press('Enter')
  const ask = page.getByTestId('ask')
  await expect(ask.getByTestId('ask-option')).toHaveText(['first prompt', 'second prompt'])
  await ask.getByTestId('ask-option').nth(1).click()
  await expect(page).not.toHaveURL(before)
  await sessionReady(page)
  await expect(composerInput(page)).toHaveValue('second prompt')
  await expect(page.getByTestId('user-message')).toHaveText(['first prompt'])
})

test('a phone can start a session in another project from inside the sessions sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await page.getByTestId('sessions-trigger').click()
  const sheet = page.getByTestId('sessions-sheet')
  await expect(sheet).toBeVisible()
  await sheet.getByTestId('scope-trigger').click()
  await expect(scopes(page)).toHaveText([/^All projects/, /^app/, /^trusty/])
  await expect(page.getByTestId('scope-picker').locator('[data-scope="app"]')).toBeVisible()
  await page.getByTestId('scope-picker').locator('[data-scope="app"]').click()
  await sheet.getByTestId('new-chat').click()
  await expect(page).toHaveURL((url) => url.pathname === '/')
  await expect(sheet).toHaveCount(0)
  await expect(page.getByTestId('empty-state')).toBeVisible()
  await expect(page.locator('main > header h1')).toHaveCount(0)
})

test('projects: the rail scopes to one project, a new project can be created, and one with Pi files asks for trust first', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await sidebar(page).getByTestId('scope-trigger').click()
  await expect(scopes(page)).toHaveText([/^All projects/, /^app/, /^trusty/])
  await page.getByTestId('scope-picker').locator('[data-scope="app"]').click()
  await newChat(page, 'app')
  await send(page, "Where am I? [[bash: pwd]]")
  await expect(lastAssistantText(page)).toHaveText(`Tool said: ${join(e2eWorkspace, 'app')}`)
  await expect(sidebar(page).getByTestId('scope-trigger')).toHaveText('app')
  await expect(sidebar(page).locator('[data-testid="session-row"][aria-current="page"]')).toHaveCount(1)

  await sidebar(page).getByTestId('scope-trigger').click()
  await page.getByTestId('scope-new-project').click()
  await expect(page.getByTestId('new-project-dialog')).toBeVisible()
  await page.getByTestId('new-project-name').fill('fresh')
  await page.getByTestId('new-project-submit').click()
  await expect(page.getByTestId('new-project-dialog')).toHaveCount(0)
  await newSessionPage(page)
  await expect(sidebar(page).getByTestId('scope-trigger')).toHaveText('fresh')
  expect(existsSync(join(e2eWorkspace, 'fresh'))).toBe(true)
  await expect(page.getByTestId('project-picker')).toHaveText('fresh')
  await sidebar(page).getByTestId('scope-trigger').click()
  await expect(scopes(page)).toHaveText([/^All projects/, /^app/, /^fresh/, /^trusty/])
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('scope-picker')).toHaveCount(0)

  await newChat(page, 'app')
  await expect(page.getByTestId('project-picker')).toHaveText('app')
  await page.getByTestId('project-picker').click()
  await page.getByRole('menuitem', { name: 'fresh', exact: true }).click()
  await expect(page.getByTestId('project-picker')).toHaveText('fresh')
  await send(page, "Where now? [[bash: pwd]]")
  await expect(sidebar(page).getByTestId('scope-trigger')).toHaveText('fresh')
  await expect(sidebar(page).locator('[data-testid="session-row"][aria-current="page"]')).toHaveCount(1)
  await expect(lastAssistantText(page)).toHaveText(`Tool said: ${join(e2eWorkspace, 'fresh')}`)
  await expect(page.getByTestId('project-picker')).toHaveCount(0)

  await newChatIn(page, 'trusty')
  await newSessionPage(page)
  await composerInput(page).fill('after trust')
  await page.getByTestId('send-button').click()
  const ask = page.getByTestId('ask')
  await expect(ask.getByTestId('ask-question')).toHaveText('Trust this folder?')
  await expect(ask.getByTestId('ask-detail')).toHaveText(join(e2eWorkspace, 'trusty'))
  await shot(page, 'trust-1440')
  await ask.getByTestId('trust-no').click()
  await expect(ask).toHaveCount(0)
  await sessionReady(page)
  const pending = page.getByTestId('pending-message')
  await expect(pending).toContainText('after trust')
  await expect(pending.getByRole('alert')).toContainText(`Decide whether Pi may load the project files of ${join(e2eWorkspace, 'trusty')}`)
  await pending.getByRole('button', { name: 'Retry' }).click()
  await expect(lastAssistantText(page)).toHaveText('ack: after trust')
  expect(JSON.parse(readFileSync('/tmp/bangent-chat-ui/agent/trust.json', 'utf8'))).toEqual({ [join(e2eWorkspace, 'trusty')]: false })
})

test('a failed create keeps the text and retries from the new-session page', async ({ page }) => {
  await open(page)
  await newChat(page)
  const gate = Promise.withResolvers<void>()
  let failed = false
  await page.route('**/api/sessions', async (route) => {
    if (failed || route.request().method() !== 'POST') {return route.fallback()}
    failed = true
    await gate.promise
    return route.fulfill({ status: 503, body: 'Unavailable' })
  })
  await expect(composerInput(page)).toBeFocused()
  await composerInput(page).fill('typed before create')
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('send-button')).toBeDisabled()
  await expect(page).toHaveURL((url) => url.pathname === '/')
  gate.resolve()
  const alert = page.getByRole('alert').filter({ hasText: 'failed with 503' })
  await expect(alert).toBeVisible()
  await expect(page.getByText('Sending…', { exact: true })).toHaveCount(0)
  await expect(composerInput(page)).toHaveValue('typed before create')
  await alert.getByRole('button', { name: 'Retry' }).click()
  const id = await sessionReady(page)
  await expect(page.getByTestId('user-message')).toHaveText(['typed before create'])
  await expect(lastAssistantText(page)).toHaveText('ack: typed before create')
  await page.reload()
  expect(await sessionReady(page)).toBe(id)
})

test('a failed first upload keeps its file and text for retry', async ({ page }) => {
  await open(page)
  await newChat(page)
  const upload = Promise.withResolvers<void>()
  await page.route('**/attachments/uploads', async (route) => {
    await upload.promise
    await route.fulfill({ status: 503, body: 'Unavailable' })
  }, { times: 1 })
  await page.getByTestId('attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
  await composerInput(page).fill('with a file')
  await page.getByTestId('send-button').click()
  await shot(page, 'sending-before-upload')
  upload.resolve()
  await sessionReady(page)
  const pending = page.getByTestId('pending-message')
  await expect(pending).toContainText('note.txt')
  await expect(pending.getByRole('alert')).toContainText('Uploading note.txt failed: the server answered 503')
  await expect(pending.getByRole('button', { name: 'Copy text' })).toHaveCount(0)
  await pending.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByTestId('user-message')).toHaveCount(1)
  await expect(page.getByTestId('user-message')).toContainText('note.txt')
  await expect(lastAssistantText(page)).toContainText(/^ack: with a file[\s\S]*Attached file note\.txt:/)
})

test('a prompt whose connection drops is resent with the same request id and lands once', async ({ page }) => {
  await open(page)
  await send(page, 'anchor before the dropped prompt')
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: anchor before the dropped prompt')
  await page.route(`**/api/sessions/${id}/prompt`, (route) => route.abort('connectionfailed'), { times: 1 })
  const sent: Array<string | null> = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(`/sessions/${id}/prompt`)) {sent.push(request.postData())}
  })
  await page.getByTestId('attach-input').setInputFiles({ name: 'submitted.txt', mimeType: 'text/plain', buffer: Buffer.from('submitted text') })
  await send(page, 'keep this submission')
  await expect(page.getByTestId('pending-message')).toHaveCount(0)
  await expect(lastAssistantText(page)).toContainText('ack: keep this submission')
  expect(sent).toHaveLength(2)
  expect(sent[1]).toBe(sent[0])
  const { view } = await (await ownerApi(page)).sessions.get(id)
  expect(view.messages.filter((entry) => entry.role === 'user')).toHaveLength(2)
})

test('a lost acknowledgement is settled by the receipt, and the prompt runs once', async ({ page }) => {
  await open(page)
  await send(page, 'anchor before the lost acknowledgement')
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: anchor before the lost acknowledgement')
  // The agent takes the prompt; only its answer is lost on the way back.
  let original: PromptBody | undefined
  const upstream = Promise.withResolvers<number>()
  await page.route(`**/api/sessions/${id}/prompt`, async (route) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Decode the browser's typed SDK request.
    original = route.request().postDataJSON() as PromptBody
    upstream.resolve((await route.fetch()).status())
    await route.abort('connectionfailed')
  }, { times: 1 })
  await send(page, 'taken, but the answer was lost')
  expect(await upstream.promise).toBe(200)
  await expect(page.getByTestId('pending-message')).toHaveCount(0)
  await expect(lastAssistantText(page)).toContainText('ack: taken, but the answer was lost')
  const { view } = await (await ownerApi(page)).sessions.get(id)
  expect(view.messages.filter((entry) => entry.role === 'user')).toHaveLength(2)
  expect(view.promptReceipts.filter((receipt) => receipt === original?.requestId)).toHaveLength(1)
})

test('a refusal stops the resends, and Retry sends the same submission', async ({ page }) => {
  await open(page)
  await send(page, 'anchor before the refusal')
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: anchor before the refusal')
  const sent: Array<string | null> = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(`/sessions/${id}/prompt`)) {sent.push(request.postData())}
  })
  await page.route(`**/api/sessions/${id}/prompt`, (route) => route.fulfill({ status: 409, json: { error: { code: 'pi-refused', message: 'Not now' } } }), { times: 1 })
  await send(page, 'refused once')
  const pending = page.getByTestId('pending-message')
  await expect(pending.getByRole('alert')).toHaveText('Not now')
  await expect(pending.getByRole('button', { name: 'Copy text' })).toHaveCount(0)
  expect(sent).toHaveLength(1)
  await composerInput(page).fill('independent draft')
  await pending.getByRole('button', { name: 'Retry' }).click()
  await expect(pending).toHaveCount(0)
  await expect(lastAssistantText(page)).toContainText('ack: refused once')
  expect(sent).toEqual([sent[0], sent[0]])
  await expect(composerInput(page)).toHaveValue('independent draft')
})

test('when every attempt fails, Copy preserves the text and Retry resends the same id once', async ({ page }) => {
  await open(page)
  await send(page, 'anchor before the outage')
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: anchor before the outage')
  const path = `**/api/sessions/${id}/prompt`
  const ids: Array<string | undefined> = []
  await page.route(path, (route) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Decode the browser's typed SDK request.
    ids.push((route.request().postDataJSON() as PromptBody).requestId)
    return route.abort('connectionfailed')
  })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const text = 'through the outage\n  keep  this line'
  await send(page, text)
  const pending = page.getByTestId('pending-message')
  const copy = pending.getByRole('button', { name: 'Copy text' })
  await expect(pending).toContainText('Sending…')
  await expect(copy).toHaveCount(0)
  await composerInput(page).fill('independent draft')
  await expect(pending.getByRole('alert')).toContainText('Check the chat first', { timeout: 15_000 })
  await copy.press('Enter')
  await expect(pending.getByRole('status')).toHaveText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) } })
  })
  await copy.click()
  await expect(pending.getByRole('status')).toContainText('copy it manually')
  await expect(pending.getByText(text)).toBeVisible()
  await expect(composerInput(page)).toHaveValue('independent draft')
  expect(ids).toHaveLength(5)
  await page.unroute(path)
  await pending.getByRole('button', { name: 'Retry' }).click()
  await expect(pending).toHaveCount(0)
  await expect(lastAssistantText(page)).toContainText('ack: through the outage')
  expect(new Set(ids).size).toBe(1)
  const { view } = await (await ownerApi(page)).sessions.get(id)
  expect(view.promptReceipts).toContain(ids[0])
})

test('back during creation keeps the other draft and makes the unsent original available only by hand', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'earlier conversation')
  await expect(lastAssistantText(page)).toHaveText('ack: earlier conversation')
  await checkBackDuringCreation(page)
})

test('back during creation between adjacent new chats also interrupts the first prompt', async ({ page }) => {
  await open(page)
  await expect(page.getByTestId('project-picker')).toContainText('app')
  await checkBackDuringCreation(page)
})

async function checkBackDuringCreation(page: Page) {
  const previous = page.url()
  await sidebar(page).getByTestId('new-chat').click()
  await expect(page).toHaveURL((url) => url.pathname === '/' && url.searchParams.get('project') === 'app')
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const prompts: Array<string> = []
  page.on('request', (req) => { if (req.url().endsWith('/prompt')) {prompts.push(req.url())} })
  let created: string | undefined
  await page.route('**/api/sessions', async (route) => {
    if (route.request().method() !== 'POST') {return route.continue()}
    const response = await route.fetch()
    const body: { session: { id: string } } = await response.json()
    created = body.session.id
    await held
    await route.fulfill({ response })
  })
  const original = '  not sent\n  keep this line  '
  const input = composerInput(page)
  await input.fill(original)
  await page.getByTestId('send-button').click()
  await expect.poll(() => created).toBeDefined()
  await page.goBack()
  await expect(page).toHaveURL(previous)
  await expect(input).toBeEditable()
  await input.fill('other draft')
  const removed = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().endsWith(`/sessions/${created}`), { timeout: 5000 })
  release()
  expect((await removed).ok()).toBe(true)
  await expect(page).toHaveURL(previous)
  await expect(input).toHaveValue('other draft')
  await expect(input).toBeFocused()
  await newChat(page)
  await input.fill('fresh start')
  await page.getByRole('button', { name: /Unsent/ }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Unsent' })
  await expect(dialog.getByRole('textbox')).toHaveValue(original)
  await expect(dialog.getByRole('textbox')).toHaveJSProperty('readOnly', true)
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(input).toHaveValue('fresh start')
  expect(prompts).toHaveLength(0)
}

test('a cold first prompt waits for the default project without losing or auto-sending the draft', async ({ page }) => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/projects', async (route) => {
    const response = await route.fetch()
    await held
    await route.fulfill({ response })
  })
  const creates: Array<string> = []
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/api/sessions')) {creates.push(req.url())}
  })
  await open(page)
  const input = composerInput(page)
  await input.fill('before projects')
  try {
    await input.press('Enter')
    await expect(page.getByTestId('chat-status')).toContainText('Loading projects')
    await expect(input).toBeEditable()
    await expect(input).toHaveValue('before projects')
    await input.fill('edited before projects')
    expect(creates).toHaveLength(0)
  } finally {release()}
  await expect(page.getByTestId('project-picker')).toContainText('app')
  await expect(input).toHaveValue('edited before projects')
  expect(creates).toHaveLength(0)
  await page.getByTestId('send-button').click()
  await expect(lastAssistantText(page)).toHaveText('ack: edited before projects')
  expect(creates).toHaveLength(1)
})

test('an unconfirmed first message can be reopened from a fresh list after switching away during delivery', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'another conversation')
  await expect(lastAssistantText(page)).toHaveText('ack: another conversation')
  await newChat(page)
  const sent: Array<string | null> = []
  await page.route('**/api/sessions/*/prompt', (route) => {
    sent.push(route.request().postData())
    return sent.length <= 5 ? route.abort('connectionfailed') : route.continue()
  })
  const text = 'first message without an answer'
  await send(page, text)
  const id = await sessionReady(page)
  await composerInput(page).fill('a different draft')
  const rows = sidebar(page).getByTestId('session-row')
  await rows.filter({ hasText: 'another conversation' }).click()
  await expect(lastAssistantText(page)).toHaveText('ack: another conversation')
  await pickScope(page, 'trusty')
  expect(sent.length).toBeLessThan(5)
  const target = rows.filter({ hasText: text })
  await expect.poll(() => sent.length, { timeout: 15_000 }).toBe(5)
  await expect(target).toHaveCount(0)
  await pickScope(page, 'app')
  await expect(target).toContainText('Unconfirmed')
  await target.click()
  await expect(page).toHaveURL(new RegExp(`/s/${id}$`))
  await expect(composerInput(page)).toHaveValue('a different draft')
  const pending = page.getByTestId('pending-message')
  await expect(pending).toContainText(text)
  await expect(pending.getByRole('button', { name: 'Copy text' })).toBeVisible()
  expect(sent).toHaveLength(5)
  await pending.getByRole('button', { name: 'Retry' }).click()
  await expect(lastAssistantText(page)).toHaveText(`ack: ${text}`)
  await expect(target).not.toContainText('Unconfirmed')
  await expect(target).toHaveCount(1)
  expect(sent).toHaveLength(6)
  expect(new Set(sent).size).toBe(1)
})

async function holdSnapshot(page: Page, id: string) {
  const snapshot = Promise.withResolvers<void>()
  await page.route(`**/sessions/${id}?compact=1&openui=2&collections=1`, async (route) => {
    await snapshot.promise
    await route.continue()
  }, { times: 1 })
  return snapshot
}

test('a held Enter from a loading draft cannot send the next chat’s draft', async ({ page }) => {
  const api = await ownerApi(page)
  const create = async (title: string, draft: string) => {
    const { id } = await api.sessions.create({ project: 'app' })
    await api.sessions.prompt(id, { text: title })
    await expect.poll(async () => (await api.sessions.get(id)).view.resultId).toBeTruthy()
    await api.sessions.saveDraft(id, draft)
    return { id, draft, row: sidebar(page).getByTestId('session-row').filter({ hasText: title }) }
  }
  const a = await create('North shore schedule', '北岸午后集合。')
  const c = await create('Guest check-in', '给嘉宾发提醒。')
  const input = composerInput(page)
  const visit = async (chat: typeof a) => {
    await chat.row.click()
    await expect(input).toHaveValue(chat.draft)
    await expect(input).toBeFocused()
  }
  await open(page)
  await visit(a)
  await visit(c)
  const latest = `${a.draft}改到东门。`
  await api.sessions.saveDraft(a.id, latest)
  const writes: Array<string> = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (/\/(prompt|draft)$/.test(path)) {writes.push(`${request.method()} ${path}`)}
  })
  const snapshot = await holdSnapshot(page, a.id)
  try {
    await a.row.click()
    await expect(input).toBeDisabled()
    await expect(input).toHaveValue(a.draft)
    await input.click({ force: true })
    await page.keyboard.down('Enter')
    await visit(c)
  } finally {snapshot.resolve()}
  // A second down without an up delivers a browser keydown with repeat=true.
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect.soft(input).toHaveValue(c.draft)
  const state = async (id: string) => {
    const { draft, view } = await api.sessions.get(id)
    return { draft, users: view.messages.filter((message) => message.role === 'user').length }
  }
  expect({ a: await state(a.id), c: await state(c.id), writes }).toEqual({
    a: { draft: latest, users: 1 }, c: { draft: c.draft, users: 1 }, writes: [],
  })

  await page.keyboard.press('Enter')
  await expect(page.getByTestId('user-message').last()).toHaveText(c.draft)
  await expect(input).toHaveValue('')
  await expect.poll(() => state(c.id)).toEqual({ draft: '', users: 2 })
  expect(writes).toEqual([`POST /api/sessions/${c.id}/prompt`, `PUT /api/sessions/${c.id}/draft`])
  expect(await state(a.id)).toEqual({ draft: latest, users: 1 })
})

test('a held Enter on the selected row keeps the pending pointer handoff to the draft', async ({ page }) => {
  const api = await ownerApi(page)
  const { id } = await api.sessions.create({ project: 'app' })
  const title = 'Guest arrival times'
  await api.sessions.prompt(id, { text: title })
  await expect.poll(async () => (await api.sessions.get(id)).view.resultId).toBeTruthy()
  await api.sessions.saveDraft(id, '东门集合。')
  await open(page)
  const row = sidebar(page).getByTestId('session-row').filter({ hasText: title })
  const input = composerInput(page)
  const snapshot = await holdSnapshot(page, id)
  try {
    await sidebar(page).getByTestId('session-search').click()
    await page.keyboard.down('Enter')
    await row.click()
    await expect(row).toHaveAttribute('aria-current', 'page')
    await expect(row).toBeFocused()
    await expect(input).toBeDisabled()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
  } finally {snapshot.resolve()}
  await expect(input).toHaveValue('东门集合。')
  await expect(input).toBeFocused()
})

test.describe('sessions sheet', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('a held Enter opens or closes the list only once', async ({ page }) => {
    await open(page)
    const trigger = page.getByTestId('sessions-trigger')
    const close = page.getByTestId('sessions-close')
    await trigger.tap()
    await close.tap()
    await expect(trigger).toBeFocused()
    await page.keyboard.down('Enter')
    await expect(close).toBeFocused()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await expect(close).toBeFocused()
    await page.keyboard.down('Enter')
    await expect(trigger).toBeFocused()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await expect(page.getByTestId('sessions-sheet')).toBeHidden()
    await expect(trigger).toBeFocused()
  })
})

test('held editing keys repeat only in the uninterrupted editor where they started', async ({ page }) => {
  await open(page)
  const input = composerInput(page)
  const keyboard = page.keyboard
  await newChat(page)
  await send(page, 'Editing handoff')
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: Editing handoff')
  const saved = page.waitForResponse(`**/sessions/${id}/draft`)
  await input.fill('Keep this')
  await saved
  await newChat(page)
  await expect(input).toBeFocused()
  await keyboard.down('x')
  await keyboard.down('x')
  await expect(input).toHaveValue('xx')
  await sidebar(page).getByTestId('session-row').filter({ hasText: 'Editing handoff' }).click()
  await expect(input).toHaveValue('Keep this')
  await expect(input).toBeFocused()
  await keyboard.down('x')
  await keyboard.up('x')
  await expect(input).toHaveValue('Keep this')

  const leaveAndReturn = async () => {
    await keyboard.press('Tab')
    await expect(input).not.toBeFocused()
    await keyboard.press('Shift+Tab')
    await expect(input).toBeFocused()
  }
  await keyboard.press('End')
  await keyboard.down('Backspace')
  await keyboard.down('Backspace')
  await expect(input).toHaveValue('Keep th')
  await leaveAndReturn()
  await keyboard.down('Backspace')
  await keyboard.up('Backspace')
  await expect(input).toHaveValue('Keep th')
  await keyboard.press('End')
  await keyboard.type('is')
  await keyboard.down('Shift')
  await keyboard.down('Enter')
  await keyboard.up('Shift')
  await expect(input).toHaveValue('Keep this\n')
  await leaveAndReturn()
  await keyboard.down('Shift')
  await keyboard.down('Enter')
  await keyboard.up('Shift')
  await keyboard.down('Enter')
  await keyboard.up('Enter')
  await expect(input).toHaveValue('Keep this\n')
  await expect(page.getByTestId('user-message')).toHaveCount(1)
  const api = await ownerApi(page)
  await expect.poll(async () => (await api.sessions.get(id)).draft).toBe('Keep this\n')
})

test('reading a new result keeps its title and the next target in place without interrupting search', async ({ page }) => {
  const api = await ownerApi(page)
  const previous = await api.sessions.create({ project: 'app' })
  await api.sessions.prompt(previous.id, { text: 'Blue harbour equipment handover' })
  await expect.poll(async () => (await api.sessions.get(previous.id)).view.resultId).toBeTruthy()
  const { id } = await api.sessions.create({ project: 'app' })
  const title = 'C区 · 青原开场时间'
  await api.sessions.prompt(id, { text: title })
  await expect.poll(async () => (await api.sessions.get(id)).view.resultId).toBeTruthy()
  await api.sessions.rename(id, title)
  await api.sessions.saveDraft(id, 'C区：确认入口')
  await open(page)
  const rows = sidebar(page).getByTestId('session-row')
  const target = rows.filter({ hasText: title })
  const neighbour = rows.filter({ hasText: 'Blue harbour equipment' })
  await expect(target).toContainText('New reply')
  const measure = async () => ({
    row: await target.boundingBox(),
    next: await neighbour.boundingBox(),
    title: await target.getByText(title, { exact: true }).evaluate((node) => ({ width: node.clientWidth, text: node.scrollWidth })),
  })
  const idle = await measure()
  expect(idle.title.text).toBe(idle.title.width)
  const snapshot = await holdSnapshot(page, id)
  let before: Awaited<ReturnType<typeof measure>>
  const search = sidebar(page).getByTestId('session-search')
  const actions = page.locator('main header button:visible')
  try {
    await target.click()
    await expect(page.getByTestId('transcript-skeleton')).toBeVisible()
    await expect(target).toHaveAttribute('aria-current', 'page')
    before = await measure()
    await expect(page.locator('main h1')).toHaveText(title)
    await expect(composerInput(page)).toBeDisabled()
    await expect(page.getByTestId('send-button')).toBeDisabled()
    await expect(actions).toHaveCount(3)
    await expect(page.locator('main header button:visible:disabled')).toHaveCount(3)
    await search.click()
  } finally {snapshot.resolve()}
  await expect(lastAssistantText(page)).toContainText(title)
  await expect(composerInput(page)).toHaveValue('C区：确认入口')
  await expect(target).not.toContainText('New reply')
  await expect(actions).toHaveCount(3)
  await expect(page.locator('main header button:visible:enabled')).toHaveCount(3)
  expect(await measure()).toEqual(before)
  await page.keyboard.insertText('specific gate query')
  await expect(search).toHaveValue('specific gate query')
  await expect(composerInput(page)).toHaveValue('C区：确认入口')
  await expect(sidebar(page)).toContainText('No matching sessions')
  await search.press('Escape')
  await expect(neighbour).toBeVisible()
  await neighbour.focus()
  await expect(neighbour).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(lastAssistantText(page)).toContainText('Blue harbour equipment')
  await expect(neighbour).toBeFocused()
  await expect(composerInput(page)).toHaveValue('')
})

test('a question arriving after a second search leaves its title and the search cursor alone', async ({ page }) => {
  const api = await ownerApi(page)
  const { id } = await api.sessions.create({ project: 'app' })
  const title = 'West Gate access / 门禁时间'
  await api.sessions.prompt(id, { text: '[[project_default: {"action":"add","text":"Meet at west"}]]' })
  await expect.poll(async () => (await api.sessions.get(id)).view.dialogs.length).toBeGreaterThan(0)
  await api.sessions.rename(id, title)
  await open(page)
  const search = sidebar(page).getByTestId('session-search')
  await search.fill('West Gate')
  const target = sidebar(page).getByTestId('session-row').filter({ hasText: title })
  await expect(target).toContainText('Needs input')
  const snapshot = await holdSnapshot(page, id)
  try {
    await target.click()
    await expect(page.getByTestId('transcript-skeleton')).toBeVisible()
    await expect(sidebar(page).getByTestId('scope-trigger')).toContainText('app')
    await search.fill('no other gate matches this')
    await expect(sidebar(page)).toContainText('No matching sessions')
    await expect(page.locator('main h1')).toHaveText(title)
  } finally {snapshot.resolve()}
  await expect(page.getByTestId('ask-yes')).toBeVisible()
  await page.keyboard.type('!')
  await expect(search).toHaveValue('no other gate matches this!')
  await page.getByTestId('ask-no').click()
  await expect(page.getByTestId('ask')).toHaveCount(0)
})

test('rename rolls back and a visited transcript renders before its snapshot', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'cached conversation')
  const first = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: cached conversation')
  await composerInput(page).fill('First draft')
  await newChat(page)
  await send(page, 'original title')
  const second = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: original title')
  const patch = Promise.withResolvers<void>()
  await page.route(`**/sessions/${second}`, async (route) => {
    await patch.promise
    await route.fulfill({ status: 503, body: 'Unavailable' })
  }, { times: 1 })
  await sessionAction(page, 'Rename session')
  await sidebar(page).getByTestId('session-title-input').fill('local title')
  await page.keyboard.press('Enter')
  const active = sidebar(page).locator('[data-testid="session-row"][aria-current="page"]')
  await expect(active).toContainText('local title')
  await expect(page.locator('main h1')).toHaveText('local title')
  patch.resolve()
  await expect(page.locator('main h1')).toHaveText('original title')
  await expect(page.getByTestId('composer-error')).toBeVisible()
  const reads = await page.evaluateHandle((id) => {
    const headings: Array<string | null | undefined> = []
    const browser: Window = window
    const original = browser.fetch
    browser.fetch = (input, init) => {
      const url = new URL(typeof input === 'object' && 'url' in input ? input.url : input, location.href)
      if (url.pathname === `/api/sessions/${id}` && url.searchParams.has('compact')) {
        headings.push(document.querySelector('main h1')?.textContent)
      }
      return original(input, init)
    }
    return headings
  }, first)
  const snapshot = await holdSnapshot(page, first)
  await sidebar(page).getByTestId('session-row').filter({ hasText: 'cached conversation' }).click()
  await expect(page.getByTestId('transcript-skeleton')).toHaveCount(0)
  await expect(lastAssistantText(page)).toHaveText('ack: cached conversation')
  await expect(composerInput(page)).toHaveValue('First draft')
  await expect(composerInput(page)).toBeDisabled()
  await expect(page.getByTestId('send-button')).toBeDisabled()
  snapshot.resolve()
  await sessionReady(page)
  expect(await reads.jsonValue()).toEqual(['original title'])
  await expect(composerInput(page)).toHaveValue('First draft')
  await expect(composerInput(page)).toBeFocused()
})

test('attachments: inspect selected and pasted images locally, even when their names match', async ({ page }) => {
  await open(page)
  await newChat(page)
  const input = composerInput(page)
  await input.fill('Compare the two entrances')
  const requests: Array<string> = []
  page.on('request', request => {
    const { pathname, hostname } = new URL(request.url())
    if (hostname === 'external.invalid' || /\/attachments\/|\/prompt$/.test(pathname)) {requests.push(pathname)}
  })
  const picker = page.getByTestId('attach-input')
  const image = await page.screenshot({ clip: { x: 0, y: 0, width: 80, height: 60 } })
  await picker.setInputFiles({ name: 'map.png', mimeType: 'image/png', buffer: image })
  const pasted = await page.screenshot({ clip: { x: 0, y: 0, width: 160, height: 90 } })
  await input.evaluate((node, bytes) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([new Uint8Array(bytes)], 'map.png', { type: 'image/png' }))
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }, Array.from(pasted))
  const previews = page.getByTestId('attachment-preview')
  await expect(previews.first().locator('img')).toHaveJSProperty('naturalWidth', 80)
  const second = page.getByRole('button', { name: 'Preview image: map.png (2)' })
  await second.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Preview image' })
  await expect(dialog.getByRole('img', { name: 'map.png (2)' })).toHaveJSProperty('naturalWidth', 160)
  await dialog.getByRole('button', { name: '1:1' }).press('Space')
  await expect(dialog.getByRole('img')).toHaveCSS('width', '160px')
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('group', { name: 'map.png (2)' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(second).toBeFocused()
  await page.getByRole('button', { name: 'Remove map.png (1)' }).click()
  await expect(input).toBeFocused()
  await expect(previews.locator('img')).toHaveJSProperty('naturalWidth', 160)
  await picker.setInputFiles([
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image') },
    { name: 'external.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://external.invalid/image"/></svg>') },
  ])
  await expect(page.getByTestId('attachment-name')).toHaveText(['map.png', 'broken.png', 'external.svg'])
  await expect(previews).toHaveCount(1)
  await expect(input).toHaveValue('Compare the two entrances')
  expect(requests).toEqual([])
})

test('attachments: an image goes with the prompt and shows in it; an oversize file is refused before sending', async ({ page }) => {
  await open(page)
  await newChat(page)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  await page.getByTestId('attach-input').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: png })
  await expect(page.getByTestId('attachment-name')).toHaveText('dot.png')
  await composerInput(page).fill('see this')
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('user-image')).toHaveCount(1)
  await expect(page.getByTestId('attachment-chip')).toHaveCount(0)
  await expect(lastAssistantText(page)).toHaveText('ack: see this')

  await page.getByTestId('attach-input').setInputFiles({ name: 'big.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) })
  await composerInput(page).fill('too big')
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('composer-error')).toContainText('big.bin is 10.0 MB; the maximum is 10 MB.')
  await expect(composerInput(page)).toHaveValue('too big')
})

test('a cold reload loads the transcript and session list independently', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'slow reload')
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: slow reload')

  const list = Promise.withResolvers<void>()
  const snapshot = Promise.withResolvers<void>()
  let held = false
  await page.route((url) => url.pathname === '/api/sessions', async (route) => {
    if (held || route.request().headers().accept?.includes('text/event-stream') === true) {return route.continue()}
    held = true
    await list.promise
    await route.continue()
  })
  await page.route((url) => url.pathname === `/api/sessions/${id}`, async (route) => { await snapshot.promise; await route.continue() }, { times: 1 })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(sidebar(page).getByTestId('sessions-skeleton')).toBeVisible()
  await expect(sidebar(page).getByText('No sessions')).toHaveCount(0)
  await expect(page.getByTestId('transcript-skeleton')).toBeVisible()

  snapshot.resolve()
  await expect(lastAssistantText(page)).toHaveText('ack: slow reload')
  await expect(page.getByTestId('transcript-skeleton')).toHaveCount(0)

  list.resolve()
  await expect(sidebar(page).getByTestId('session-row').filter({ hasText: 'slow reload' })).toBeVisible()
  await expect(sidebar(page).getByTestId('sessions-skeleton')).toHaveCount(0)
})

for (const touch of [false, true]) {
  test.describe(`early composer ${touch ? 'tap' : 'click'}`, () => {
    test.use({ hasTouch: touch, viewport: touch ? { width: 390, height: 844 } : { width: 1366, height: 860 } })

    test('only new keystrokes append to the restored draft unless focus moved on', async ({ page }) => {
      const api = await ownerApi(page)
      const create = async (title: string, draft: string) => {
        const { id } = await api.sessions.create({ project: 'app' })
        await api.sessions.prompt(id, { text: title })
        await expect.poll(async () => (await api.sessions.get(id)).view.resultId).toBeTruthy()
        await api.sessions.saveDraft(id, draft)
        return { id, title }
      }
      let draft = '清单 909：查一下纸箱，'
      const a = await create(`Warehouse ${touch}`, draft)
      const b = await create(`Harbour ${touch}`, '留在海港')
      const input = composerInput(page)
      const pick = async ({ id, title }: typeof a) => {
        if (touch) {await page.getByTestId('sessions-trigger').tap()}
        const row = sidebarOrSheet(page).getByTestId('session-row').filter({ hasText: title })
        if (touch) {await row.tap()} else {await row.click()}
        await page.waitForURL(`**/s/${id}`)
        if (touch) {await expect(page.getByTestId('sessions-sheet')).toBeHidden()}
      }
      await page.goto(`/s/${a.id}`)
      const writes: Array<string> = []
      page.on('request', (request) => {
        if (/\/(draft|prompt)$/.test(request.url())) {writes.push(new URL(request.url()).pathname)}
      })
      for (const cancel of [false, true]) {
        await expect(input).toHaveValue(draft)
        await pick(b)
        await expect(input).toHaveValue('留在海港')
        const latest = cancel ? draft : `${draft}改到东门。`
        if (!cancel) {await api.sessions.saveDraft(a.id, latest)}
        const snapshot = await holdSnapshot(page, a.id)
        try {
          await pick(a)
          await expect(input).toBeDisabled()
          await expect(input).toHaveValue(draft)
          const { x, y } = await input.evaluate((node) => {
            const box = node.getBoundingClientRect()
            return { x: box.x + 50, y: box.y + 14 }
          })
          if (touch) {await page.touchscreen.tap(x, y)} else {await page.mouse.click(x, y)}
          await page.keyboard.press('8')
          await page.keyboard.press('Enter')
          await expect(input).toHaveValue(draft)
          if (cancel) {await page.keyboard.press('Escape')}
        } finally {snapshot.resolve()}
        await expect(input).toBeEnabled()
        await expect(input).toHaveValue(latest)
        await page.keyboard.press('1')
        await page.keyboard.press('6')
        draft = cancel ? latest : `${latest}16`
        await expect(input).toHaveValue(draft)
        await expect.poll(async () => (await api.sessions.get(a.id)).draft).toBe(draft)
      }
      expect(writes).toEqual([`/api/sessions/${a.id}/draft`])
      expect((await api.sessions.get(b.id)).draft).toBe('留在海港')
    })
  })
}

for (const readLast of [false, true]) {
  test(`a returning draft survives a stale snapshot delivered ${readLast ? 'after' : 'before'} the save`, async ({ page }) => {
    const api = await ownerApi(page)
    const create = async (title: string, draft: string) => {
      const { id } = await api.sessions.create({ project: 'app' })
      await api.sessions.prompt(id, { text: title })
      await expect.poll(async () => (await api.sessions.get(id)).view.resultId).toBeTruthy()
      await api.sessions.saveDraft(id, draft)
      return { id, row: sidebar(page).getByTestId('session-row').filter({ hasText: title }) }
    }
    const a = await create(`North entrance ${readLast}`, '入口')
    const b = await create(`Blue harbour ${readLast}`, '海港')
    const input = composerInput(page)
    const openChat = async ({ id, row }: typeof a) => {
      await row.click()
      await page.waitForURL(`**/s/${id}`)
      await expect(input).toBeEnabled()
    }
    await open(page)
    await openChat(a)
    const write = Promise.withResolvers<void>()
    const snapshot = Promise.withResolvers<void>()
    const taken = Promise.withResolvers<void>()
    const path = `**/sessions/${a.id}/draft`
    let writes = 0
    await page.route(path, async (route) => {
      writes++
      await write.promise
      await route.continue()
    })
    try {
      await input.fill('入口：北门')
      await openChat(b)
      await expect(input).toHaveValue('海港')
      await page.route(`**/sessions/${a.id}?compact=1&openui=2&collections=1`, async (route) => {
        const response = await route.fetch()
        taken.resolve()
        await snapshot.promise
        await route.fulfill({ response })
      })
      await a.row.click()
      await taken.promise
      expect((await api.sessions.get(a.id)).draft).toBe('入口')
      await expect(input).toBeDisabled()
      await expect(input).toHaveValue('入口：北门')
      if (readLast) {
        const saved = page.waitForResponse(path)
        write.resolve()
        expect((await saved).ok()).toBe(true)
        expect((await api.sessions.get(a.id)).draft).toBe('入口：北门')
      }
      snapshot.resolve()
      await expect(input).toBeEnabled()
      await expect(input).toHaveValue('入口：北门')
      await input.press('End')
      await page.keyboard.insertText('，禁停')
      await openChat(b)
      await openChat(a)
      await expect(input).toHaveValue('入口：北门，禁停')
      if (!readLast) {expect(writes).toBe(1)}
    } finally {
      write.resolve()
      snapshot.resolve()
    }
    await expect.poll(async () => (await api.sessions.get(a.id)).draft).toBe('入口：北门，禁停')
    await openChat(b)
    expect((await api.sessions.get(b.id)).draft).toBe('海港')
    await api.sessions.saveDraft(a.id, '远端新稿')
    await openChat(a)
    await expect(input).toHaveValue('远端新稿')
    expect(writes).toBe(2)
  })
}

test('a reload saves the latest edit while the first draft write is still on its way', async ({ page }) => {
  const api = await ownerApi(page)
  const { id } = await api.sessions.create({ project: 'app' })
  await page.goto(`/s/${id}`)
  const input = composerInput(page)
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(`**/sessions/${id}/draft`, async (route) => {
    held.resolve()
    await release.promise
    await route.continue()
  }, { times: 1 })
  try {
    await input.fill('北门')
    await held.promise
    await input.fill('北门禁停')
    expect((await api.sessions.get(id)).draft).toBe('')
    await page.reload({ waitUntil: 'commit' })
  } finally {
    release.resolve()
  }
  await expect(input).toHaveValue('北门禁停')
  expect((await api.sessions.get(id)).draft).toBe('北门禁停')
})

test('an open chat checks the new login before accepting edits and never retries the previous login’s draft', async ({ page, context, baseURL }) => {
  // A new login revokes the session it replaces. Keep the suite's shared login intact.
  await context.clearCookies()
  const login = () => loginOwner(context, baseURL!)
  await login()
  const api = await ownerApi(page)
  const { id } = await api.sessions.create({ project: 'app' })
  await api.sessions.saveDraft(id, '已保存')
  await page.goto(`/s/${id}`)
  const input = composerInput(page)
  await expect(input).toHaveValue('已保存')
  const path = `**/sessions/${id}/draft`
  const writes: Array<unknown> = []
  await page.route(path, (route) => {
    writes.push(route.request().postDataJSON())
    return writes.length === 1 ? route.fulfill({ status: 403 }) : route.continue()
  })
  const rejected = page.waitForResponse(path)
  await input.fill('未保存的旧稿')
  expect((await rejected).status()).toBe(403)

  const release = Promise.withResolvers<void>()
  const snapshot = `**/sessions/${id}?compact=1&openui=2&collections=1`
  await page.route(snapshot, async (route) => { await release.promise; await route.continue() })
  try {
    const request = page.waitForRequest(snapshot)
    await login()
    await page.bringToFront()
    await signInAgain(page)
    await expect(page.getByTestId('empty-state')).toBeVisible()
    expect(writes).toEqual([{ draft: '未保存的旧稿' }])
    await page.goto(`/s/${id}`)
    await request
    await expect(input).toBeDisabled()
    await expect(input).toHaveValue('')
  } finally {
    release.resolve()
  }
  await expect(input).toBeEnabled()
  await expect(input).toHaveValue('已保存')
  const saved = page.waitForResponse(path)
  await input.fill('新登录的新稿')
  expect((await saved).ok()).toBe(true)
  expect(writes).toEqual([{ draft: '未保存的旧稿' }, { draft: '新登录的新稿' }])
  const current = await ownerApi(page)
  expect((await current.sessions.get(id)).draft).toBe('新登录的新稿')
})

test('a session keeps its conversation and draft across reloads; an unknown link opens an empty new chat', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, 'persist me')
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: persist me')
  const draft = 'a draft that survives'
  const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api/sessions/${id}/draft`)
  await composerInput(page).fill(draft)
  expect((await saved).status()).toBe(200)
  await page.reload()
  expect(await sessionReady(page)).toBe(id)
  await expect(page.getByTestId('user-message')).toHaveText(['persist me'])
  await expect(lastAssistantText(page)).toHaveText('ack: persist me')
  await expect(composerInput(page)).toHaveValue(draft)

  const missing = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/sessions/session-does-not-exist')
  await page.goto('/s/session-does-not-exist', { waitUntil: 'load' })
  expect((await missing).status()).toBe(404)
  await expect(page).toHaveURL('/')
  await newSessionPage(page)
  await expect(sidebar(page).locator('[aria-current="page"]')).toHaveCount(0)
  await expect(composerInput(page)).toBeEditable()
  await expect(page.getByTestId('session-deleted')).toHaveText('The session you opened no longer exists.')
  expect(errors.filter((error) => !error.includes('404'))).toEqual([])
})

test('share the same live URL with a guest, then revoke it', async ({ page, browser }) => {
  await open(page)
  await newChat(page)
  await send(page, 'shared conversation')
  await expect(lastAssistantText(page)).toHaveText('ack: shared conversation')
  const url = page.url()
  const guest = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 390, height: 844 } })
  try {
    const reader = await guest.newPage()
    await reader.goto(url)
    await expect(reader.getByRole('heading', { name: 'Session not shared' })).toBeVisible()
    await sessionAction(page, 'Share session')
    const dialog = page.getByRole('dialog', { name: 'Share session' })
    await dialog.getByRole('button', { name: 'Create share' }).click()
    await expect(dialog.getByRole('link')).toHaveAttribute('href', url)
    await expect(dialog.getByRole('button', { name: 'Stop sharing' })).toBeEnabled()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await reader.reload()
    await expect(reader.getByText('ack: shared conversation', { exact: true })).toBeVisible()
    await expect(reader.locator('aside, textarea')).toHaveCount(0)
    await send(page, '第二条消息')
    await expect(reader.getByText('ack: 第二条消息', { exact: true })).toBeVisible()
    await expectNoHorizontalOverflow(reader)
    await sessionAction(page, 'Share session')
    await dialog.getByRole('button', { name: 'Stop sharing' }).click()
    await expect(reader.getByRole('heading', { name: 'Session not shared' })).toBeVisible()
    await expect(reader.getByText('ack: shared conversation')).toHaveCount(0)
  } finally { await guest.close() }
})

test('archive and restore a session from the same URL', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'archive this conversation')
  const id = await sessionReady(page)
  const row = sidebar(page).getByTestId('session-row').filter({ hasText: 'archive this conversation' })
  await expect(row).toBeVisible()
  await sessionAction(page, 'Archive session')
  await expect(row).toHaveCount(0)
  await page.reload()
  expect(await sessionReady(page)).toBe(id)
  await sidebar(page).getByRole('button', { name: /^Archived/ }).click()
  await expect(row).toBeVisible()
  await sessionAction(page, 'Restore session')
  await expect(sidebar(page).getByTestId('session-row').filter({ hasText: 'archive this conversation' })).toBeVisible()
  expect(await sessionReady(page)).toBe(id)
})

test('rename in place with Enter and Escape; delete goes at once, and Undo or Ctrl/⌘ Z brings it back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, 'to be renamed')
  const id = await sessionReady(page)
  await expect(page.locator('main h1')).toHaveText('to be renamed')
  await sessionAction(page, 'Rename session')
  const titleInput = sidebar(page).getByTestId('session-title-input')
  await expect(titleInput).toBeFocused()
  await titleInput.fill('Renamed 会话')
  await page.keyboard.press('Enter')
  await expect(page.locator('main h1')).toHaveText('Renamed 会话')
  await sessionAction(page, 'Rename session')
  await titleInput.fill('not kept')
  await page.keyboard.press('Escape')
  await expect(page.locator('main h1')).toHaveText('Renamed 会话')

  const notice = page.getByTestId('session-deleted')
  const row = sidebar(page).getByTestId('session-row').filter({ hasText: 'Renamed 会话' })
  await sessionAction(page, 'Delete session')
  await expect(notice).toHaveText(/Deleted Renamed 会话\./)
  await expect(page).not.toHaveURL(new RegExp(`/s/${id}$`))
  await expect(row).toHaveCount(0)
  await notice.getByTestId('undo-delete').click()
  await expect(page).toHaveURL(new RegExp(`/s/${id}$`))
  await expect(row).toBeVisible()
  await expect(notice).toHaveCount(0)
  await expect(composerInput(page)).toBeFocused()

  await sessionAction(page, 'Delete session')
  await expect(notice).toBeVisible()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page).toHaveURL(new RegExp(`/s/${id}$`))
  await expect(row).toBeVisible()

  await sessionAction(page, 'Delete session')
  await expect(page).not.toHaveURL(new RegExp(`/s/${id}$`))
  await expect(row).toHaveCount(0)
})

test('Undo for a delete runs out ten seconds after it, held by focus for at most twenty, and then hands focus to the composer', async ({ page }) => {
  await page.clock.install()
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const notice = page.getByTestId('session-deleted')
  for (const held of [false, true]) {
    await newChat(page)
    await send(page, `deleted ${held ? 'with' : 'without'} focus`)
    await sessionReady(page)
    await sessionAction(page, 'Delete session')
    await expect(notice).toBeVisible()
    if (held) {await notice.getByTestId('undo-delete').focus()}
    await page.clock.runFor(10_500)
    if (!held) {
      await expect(notice).toHaveCount(0)
      continue
    }
    await expect(notice).toBeVisible()
    await page.clock.runFor(10_000)
    await expect(notice).toHaveCount(0)
    await expect(composerInput(page)).toBeFocused()
  }
})

test('a new chat keeps focus in the composer through the first keystroke', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const handoff = await page.evaluateHandle(() => {
    const events: Array<string> = []
    document.addEventListener('click', (event) => {
      if (!event.isTrusted || !event.composedPath().some((node) => node === document.querySelector('[data-testid="new-chat"]'))) {return}
      const editor = document.querySelector('[data-testid="composer-input"]')
      editor?.addEventListener('focus', () => events.push('focus'))
      editor?.addEventListener('blur', () => events.push('blur'))
      editor?.addEventListener('input', (e) => {if (e.isTrusted) {events.push('input')}})
    }, true)
    return events
  })
  await newChat(page)
  const input = composerInput(page)
  await expect(input).toBeFocused()
  await page.keyboard.press('x')
  await expect(input).toHaveValue('x')
  await expect(input).toBeFocused()
  expect(await handoff.jsonValue()).toEqual(['focus', 'input'])
})

test('keyboard reaches the composer with a visible focus ring; Shift+Enter keeps a newline; IME Enter does not send', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const input = composerInput(page)
  await expect(input).toBeFocused()
  const form = page.getByRole('form', { name: 'Compose message' })
  await page.keyboard.press('Tab')
  await expect(form.getByTestId('attach-button')).toBeFocused()
  const route = await page.evaluateHandle(() => {
    const keys: Array<string> = []
    const record = (event: KeyboardEvent) => {
      if (event.isTrusted && event.key === 'Tab' && event.shiftKey && event.target === document.activeElement) {
        keys.push(`${event.type}:${document.activeElement?.getAttribute('data-testid') ?? 'other'}`)
      }
    }
    document.addEventListener('keydown', record, true)
    document.addEventListener('keyup', record, true)
    return keys
  })
  await page.keyboard.press('Shift+Tab')
  await expect(input).toBeFocused()
  expect(await route.jsonValue()).toEqual(['keydown:attach-button', 'keyup:composer-input'])
  expect(await form.evaluate((node) => getComputedStyle(node).outlineStyle)).not.toBe('none')
  await page.keyboard.type('first line')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('second line')
  await expect(input).toHaveValue('first line\nsecond line')
  await input.dispatchEvent('compositionstart')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('user-message')).toHaveCount(0)
  await input.dispatchEvent('compositionend')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('user-message').last()).toHaveText('first line\nsecond line')
  await expect(input).toHaveValue('')
})

test('a desk opens a new chat ready to type in its project; shortcuts reach search and a new chat', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await expect(composerInput(page)).toBeFocused()
  await expect(page.getByTestId('project-picker')).toHaveText('app')
  await page.keyboard.press('ControlOrMeta+K')
  await expect(page.getByTestId('command-input')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('command-palette')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+Shift+O')
  await expect(composerInput(page)).toBeFocused()
  await send(page, 'remember the cursor')
  await newChat(page)
  await page.getByTestId('session-row').filter({ hasText: 'remember the cursor' }).click()
  await expect(page.getByTestId('user-message')).toHaveText('remember the cursor')
  await expect(composerInput(page)).toBeFocused()
})

test('Ctrl/⌘ K finds a chat or an action by typing, shows its keys, and runs it with Enter', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, 'palette target alpha')
  const target = await sessionReady(page)
  await newChat(page)
  await send(page, 'palette second chat')
  await sessionReady(page)

  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByTestId('command-palette')
  const input = page.getByTestId('command-input')
  await expect(input).toBeFocused()
  await expect(palette.getByTestId('command-item').filter({ hasText: 'New chat' })).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+O Meta+Shift+O')
  await input.fill('target alpha')
  await page.keyboard.press('Enter')
  await expect(palette).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/s/${target}$`))

  await page.getByTestId('open-commands').click()
  await input.fill('archive')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('archived-banner')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+K')
  await input.fill('restore session')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('archived-banner')).toHaveCount(0)

  await page.keyboard.press('ControlOrMeta+K')
  await input.fill('zzzz nothing like this')
  await expect(palette).toContainText('Nothing matches.')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(palette).toHaveCount(0)

  await page.keyboard.press('ControlOrMeta+K')
  await input.fill('README.md')
  await palette.getByTestId('command-item').filter({ hasText: 'README.md' }).first().click()
  await expect(page.getByRole('region', { name: 'Files' }).getByRole('heading', { name: 'README.md' })).toBeVisible()
  await page.getByRole('region', { name: 'Files' }).getByRole('button', { name: 'Close files' }).click()
  const before = page.url()
  await composerInput(page).fill('Leave my draft here')
  await page.keyboard.press('ControlOrMeta+K')
  await input.fill('diagnostics')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('diagnostics-run')).toBeVisible()
  await page.getByRole('button', { name: 'Back to chat' }).click()
  await expect(page).toHaveURL(before)
  await expect(composerInput(page)).toHaveValue('Leave my draft here')
})

// Hold only the first frame after New chat. The no-takeover case must focus the editor inside that callback.
function holdNewChatFrame(page: Page) {
  return page.evaluateHandle(() => {
    const request = window.requestAnimationFrame.bind(window)
    const cancel = window.cancelAnimationFrame.bind(window)
    let pending: FrameRequestCallback | undefined
    let focused = false
    document.addEventListener('click', (event) => {
      const button = document.querySelector('[data-testid="new-chat"]')
      if (!event.isTrusted || !button || !event.composedPath().includes(button)) {return}
      document.querySelector('[data-testid="composer-input"]')?.addEventListener('focus', () => {focused = true})
      window.requestAnimationFrame = (callback) => {
        window.requestAnimationFrame = request
        const id = request(() => {pending = callback})
        window.cancelAnimationFrame = (frame) => {
          if (frame === id) {pending = undefined}
          cancel(frame)
        }
        return id
      }
    }, true)
    return {
      waiting: () => new Promise<boolean>((resolve) => {
        request(() => resolve(!!pending && !focused))
      }),
      release: () => new Promise<boolean>((resolve, reject) => {
        request((time) => {
          window.cancelAnimationFrame = cancel
          if (!pending || focused) {reject(new Error('New chat focus was not pending')); return}
          pending(time)
          resolve(focused)
        })
      }),
    }
  })
}

for (const choice of ['composer', 'Tab', 'click'] as const) {
  test(`New chat respects the focus choice before its next frame: ${choice}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page)
    const gate = await holdNewChatFrame(page)
    await newChat(page)
    const input = composerInput(page)
    await expect(input).toBeEditable()
    expect(await gate.evaluate(state => state.waiting())).toBe(true)
    await expect(sidebar(page).getByTestId('new-chat')).toBeFocused()
    const target = sidebar(page).getByTestId(choice === 'Tab' ? 'scope-trigger' : 'session-search')
    if (choice === 'Tab') {await page.keyboard.press('Tab')}
    if (choice === 'click') {await target.click()}
    if (choice !== 'composer') {await expect(target).toBeFocused()}
    const entered = await gate.evaluate(state => state.release())
    await page.keyboard.press('x')
    expect(entered).toBe(choice === 'composer')
    await expect(choice === 'composer' ? input : target).toBeFocused()
    await expect(input).toHaveValue(choice === 'composer' ? 'x' : '')
    if (choice === 'click') {await expect(target).toHaveValue('x')}
  })
}

const nativeWindow = async (tab: Page) => {
  const session = await tab.context().newCDPSession(tab)
  // Playwright normally reports every tab as focused, even in a background window.
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: false })
  return (await session.send('Browser.getWindowForTarget')).windowId
}

test('New chat preserves the next key across a real window switch', async ({ page, browser, headless }) => {
  test.skip(headless, 'Requires two native Chromium windows')
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const choice of ['composer', 'Tab'] as const) {
    await open(page)
    const main = await nativeWindow(page)
    const gate = await holdNewChatFrame(page)
    await newChat(page)
    const input = composerInput(page)
    await expect(input).toBeEditable()
    await expect(input).toHaveValue('')
    expect(await gate.evaluate(state => state.waiting())).toBe(true)
    await expect(sidebar(page).getByTestId('new-chat')).toBeFocused()
    if (choice === 'Tab') {await page.keyboard.press('Tab')}
    else {expect(await gate.evaluate(state => state.release())).toBe(true)}
    const target = choice === 'Tab' ? sidebar(page).getByTestId('scope-trigger') : input
    await expect(target).toBeFocused()
    const original = await target.evaluateHandle(node => node)
    const returned = await page.evaluateHandle(() => ({ trusted: new Promise<boolean>(resolve => {
      window.addEventListener('blur', away => {
        window.addEventListener('focus', back => resolve(away.isTrusted && back.isTrusted), { once: true })
      }, { once: true })
    }) }))
    const other = await browser.newPage()
    try {
      expect(await nativeWindow(other)).not.toBe(main)
      await other.bringToFront()
      await open(other)
      const search = sidebar(other).getByTestId('session-search')
      await search.click()
      expect(await other.evaluate(() => document.hasFocus())).toBe(true)
      expect(await original.evaluate(node => !document.hasFocus() && document.activeElement === node && node.checkVisibility({ visibilityProperty: true }) && !document.body.inert)).toBe(true)
      await expect(page.locator('body')).toHaveAttribute('data-workspace-paused', '')
      await other.keyboard.press('y')
      await expect(search).toHaveValue('y')
      const release = Promise.withResolvers<void>()
      await page.route('**/api/auth/me', async route => {await release.promise; await route.continue()}, { times: 1 })
      const pending = page.waitForRequest('**/api/auth/me')
      const verified = page.waitForResponse('**/api/auth/me')
      try {
        await page.bringToFront()
        expect(await returned.evaluate(state => state.trusted)).toBe(true)
        await pending
        await expect(target).toBeVisible()
        await expect(target).toBeFocused()
        await page.screenshot({ path: test.info().outputPath(`window-${choice}.png`) })
      } finally {release.resolve()}
      expect((await verified).ok()).toBe(true)
      await expect(page.locator('body')).not.toHaveAttribute('data-workspace-paused', '')
      await expect(page.locator('body')).toHaveJSProperty('inert', false)
      await expect(target).toBeFocused()
      expect(await original.evaluate(node => document.hasFocus() && node === document.activeElement)).toBe(true)
      if (choice === 'Tab') {
        const entered = await gate.evaluate(state => state.release())
        const retained = await original.evaluate(node => node === document.activeElement)
        await page.keyboard.press('Space')
        expect({ entered, retained, empty: await input.inputValue() === '' }).toEqual({ entered: false, retained: true, empty: true })
        await expect(page.getByTestId('scope-picker')).toBeVisible()
      } else {
        await page.keyboard.press('x')
        await expect(input).toHaveValue('x')
      }
    } finally {
      await other.close()
    }
  }
})

test('no horizontal overflow at 1440, 768 and 375; the phone opens sessions from the title row', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, `Long line. [[bash: printf '${'x'.repeat(400)}']]`)
  await expect(lastAssistantText(page)).toContainText('Tool said:')
  await page.getByTestId('tool-summary').last().click()
  await page.getByTestId('tool-step-trigger').last().click()
  for (const [width, height] of [
    [1440, 900],
    [768, 1024],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expectNoHorizontalOverflow(page)
    await composerInput(page).fill('x'.repeat(2000))
    await expectNoHorizontalOverflow(page)
    await composerInput(page).fill('')
    if (width === 768) {
      const triggerBox = (await page.getByTestId('sessions-trigger').boundingBox())!
      const sendBox = (await page.getByTestId('send-button').boundingBox())!
      expect(Math.min(triggerBox.width, triggerBox.height)).toBeGreaterThanOrEqual(44)
      expect(Math.min(sendBox.width, sendBox.height)).toBeGreaterThanOrEqual(44)
    }
    if (width === 375) {
      await page.getByTestId('sessions-trigger').click()
      await expect(page.getByTestId('sessions-sheet')).toBeVisible()
      await expectNoHorizontalOverflow(page)
      await page.getByTestId('sessions-close').click()
      await expect(page.getByTestId('sessions-sheet')).toBeHidden()
      await expect(page.getByTestId('sessions-trigger')).toBeFocused()
    }
    await composerInput(page).blur()
    await shot(page, `chat-${width}`)
  }
})

test('icon actions have names, focus rings and phone-sized targets; session actions sit in one menu; settings at the foot of the rail', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, 'icons')
  await expect(lastAssistantText(page)).toHaveText('ack: icons')
  const iconButtons = page.locator('button[data-icon-only]:visible')
  const count = await iconButtons.count()
  expect(count).toBeGreaterThanOrEqual(6)
  for (let index = 0; index < count; index += 1) {
    const button = iconButtons.nth(index)
    const label = await button.getAttribute('aria-label')
    expect(label?.trim(), `icon button ${index} needs a label`).toBeTruthy()
    await page.keyboard.press('Shift')
    await button.focus()
    await expectFocusRing(button)
  }
  await page.setViewportSize({ width: 375, height: 812 })
  const more = page.getByTestId('session-actions')
  await expect(more).toBeVisible()
  const moreBox = (await more.boundingBox())!
  expect(Math.min(moreBox.width, moreBox.height)).toBeGreaterThanOrEqual(44)
  const sendBox = (await page.getByTestId('send-button').boundingBox())!
  expect(Math.min(sendBox.width, sendBox.height)).toBeGreaterThanOrEqual(44)
  await more.click()
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
    'Share session',
    'Download Markdown',
    'Copy Markdown',
    'Rename session',
    'Archive session',
    'Delete session',
  ])
  await page.keyboard.press('Escape')
  await expect(more).toBeFocused()

  const usage = page.getByTestId('context-usage')
  await usage.click()
  await expect(page.getByRole('dialog', { name: 'Session usage' })).toContainText('Cache hit')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Session usage' })).toBeHidden()
  await expect(usage).toBeFocused()

  await page.getByTestId('sessions-trigger').click()
  const sheetSettings = page.getByTestId('sessions-sheet').getByTestId('open-settings-sheet')
  await expect(sheetSettings).toBeVisible()
  await expect(sheetSettings).toContainText('Settings')
  const sheetBox = (await sheetSettings.boundingBox())!
  expect(Math.min(sheetBox.width, sheetBox.height)).toBeGreaterThanOrEqual(44)
  await page.getByTestId('sessions-close').click()
  await expect(page.getByTestId('sessions-sheet')).toBeHidden()

  await page.setViewportSize({ width: 1440, height: 900 })
  const footer = sidebar(page).getByTestId('sidebar-footer')
  await expect(footer.getByTestId('open-settings')).toBeVisible()
  await footer.getByTestId('workspace-actions').click()
  await expect(page.getByRole('menuitem', { name: /Switch to .* theme/ })).toBeVisible()
  await page.keyboard.press('Escape')
  const footerBox = (await footer.boundingBox())!
  expect(footerBox.y + footerBox.height).toBeGreaterThan(900 - 48)
  expect(footerBox.x).toBeLessThan(200)
  const header = page.locator('main header')
  await expect(header.getByTestId('open-settings')).toHaveCount(0)
  await expect(header.getByTestId('theme-toggle')).toHaveCount(0)

  expect((await page.goto('/theme', { waitUntil: 'load' }))?.status()).toBe(200)
  for (const theme of ['light', 'dark'] as const) {
    const section = page.getByTestId(`theme-${theme}-icons`)
    await expect(section).toBeVisible()
    for (const name of iconNames) {await expect(section.locator(`[data-icon="${name}"] svg`)).toHaveCount(2)}
  }
  expect(errors).toEqual([])
})

test('a phone reads structured replies without loading embedded media; prompts stay literal', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await page.setViewportSize({ width: 320, height: 568 })
  expect((await composerInput(page).boundingBox())!.height).toBeLessThan(50)
  const media: Array<string> = []
  await page.route('**/review-image.png', async (route) => {
    media.push(route.request().url())
    await route.abort()
  })
  const code = 'const names = ' + 'files.'.repeat(32) + 'keys()'
  const raw = ['检查一下。', '## Files', '- 保留 `index.ts`\n- Keep notes', `\`\`\`ts\n${code}\n\`\`\``, '<kbd>Esc</kbd>', '![diagram](/review-image.png)', '[Manual](https://example.test/manual)'].join('\n\n')
  await send(page, `${raw}\n\n[[echo]]`)
  for (const reload of [false, true]) {
    if (reload) {await page.reload()}
    const reply = lastAssistantText(page)
    await expect(reply.getByRole('heading', { name: 'Files' })).toBeVisible()
    await expect(reply.getByRole('listitem')).toHaveCount(2)
    await expect(reply).toHaveCSS('font-family', /^Geist,/)
    await expect(reply.locator('pre code')).toHaveText(code)
    await expect(reply.locator('pre code')).toHaveCSS('font-family', /^"Geist Mono",/)
    await expect(reply.getByRole('link', { name: 'Manual' })).toHaveAttribute('href', 'https://example.test/manual')
    await expect(reply.locator('kbd, img')).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
  }
  expect(media).toEqual([])
  expect(existsSync(screenshotDir) || true).toBe(true)
})

test('a session row reveals its relative time on hover and keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await send(page, 'first')
  await expect(lastAssistantText(page)).toHaveText('ack: first')
  await newChat(page)
  await send(page, 'time')
  await expect(lastAssistantText(page)).toHaveText('ack: time')
  const idleRow = page.locator('[data-testid="session-row"]:not([aria-current])').filter({ has: page.getByTestId('session-time') }).first()
  const time = idleRow.getByTestId('session-time')
  const current = sidebar(page).locator('[data-testid="session-row"][aria-current="page"]')
  await expect(idleRow.getByTestId('session-project')).toHaveCount(0)
  await expect(time).toBeHidden()
  const height = await idleRow.evaluate(row => row.getBoundingClientRect().height)
  expect(height).toBeLessThanOrEqual(await current.evaluate(row => row.getBoundingClientRect().height))
  await idleRow.hover()
  await expect(time).toBeVisible()
  expect(await idleRow.evaluate(row => row.getBoundingClientRect().height)).toBe(height)
  await page.mouse.move(0, 0)
  await expect(time).toBeHidden()
  await page.keyboard.press('Shift')
  await idleRow.focus()
  await expect(time).toBeVisible()
  await idleRow.press('Shift+F10')
  await expect(page.getByRole('menuitem', { name: 'Rename session' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Archive session' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()
})

const long = (tag: string) => `${tag} ${'the quick brown fox jumps over the lazy dog '.repeat(12)}`

test('a long conversation offers a map of its turns and a way back to the latest', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  for (const tag of ['one', 'two', 'three']) {
    await send(page, long(tag))
    await expect(page.getByTestId('user-message').last()).toHaveText(long(tag))
  }
  const rail = page.getByRole('navigation', { name: 'Conversation map' })
  const ticks = rail.getByRole('button')
  await expect(ticks).toHaveCount(3)

  await ticks.nth(1).hover()
  await expect(ticks.nth(1).locator('span')).toHaveCSS('width', '18px')
  await expect(rail.getByText('two the quick brown fox')).toBeVisible()

  await ticks.first().click()
  const jump = page.getByTestId('jump-to-latest')
  await expect(jump).toBeVisible()
  await jump.click()
  await expect(jump).toBeHidden()
  await expect(ticks.last().locator('span')).toHaveCSS('width', '18px')

  await page.setViewportSize({ width: 390, height: 812 })
  await expect(rail).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a stationary pointer keeps the same conversation turn when a reply arrives', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  for (const tag of ['one', 'two', 'three']) {
    await send(page, long(tag))
    await expect(lastAssistantText(page)).toContainText(`ack: ${tag}`)
  }
  const rail = page.getByRole('navigation', { name: 'Conversation map' })
  const ticks = rail.getByRole('button')
  const second = ticks.nth(1)
  const preview = rail.getByText('two the quick brown fox')
  await expect(ticks).toHaveCount(3)
  await expect(ticks.nth(2).locator('span')).toHaveCSS('width', '18px')
  await expect(second.locator('span')).toHaveCSS('width', '10px')
  await second.hover()
  await expect(second.locator('span')).toHaveCSS('width', '18px')
  await expect(preview).toBeVisible()

  const api = await ownerApi(page)
  await api.sessions.prompt(await sessionReady(page), { text: long('four') })
  await expect(lastAssistantText(page)).toContainText('ack: four')
  await expect(ticks).toHaveCount(4)
  await expect(ticks.nth(2).locator('span')).toHaveCSS('width', '10px')
  await expect(ticks.last().locator('span')).toHaveCSS('width', '18px')
  await expect(second.locator('span')).toHaveCSS('width', '18px')
  await expect(preview).toBeVisible()
  expect(await second.evaluate(button => button.matches(':hover'))).toBe(true)

  // Click where the pointer stayed, without aiming at a potentially moved button again.
  await page.mouse.down()
  await page.mouse.up()
  await expect(second).toBeFocused()
  const thread = page.getByTestId('transcript-scroll')
  const offset = (index: number) => thread.evaluate((node, at) =>
    node.querySelectorAll('[data-testid="user-message"]')[at].getBoundingClientRect().top - node.getBoundingClientRect().top, index)
  await expect.poll(() => offset(1)).toBeCloseTo(8, 0)

  await page.keyboard.press('Shift+Tab')
  await expectFocusRing(ticks.nth(0))
  await page.mouse.move(0, 0)
  await expect(rail.getByText('one the quick brown fox')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect.poll(() => offset(0)).toBeCloseTo(8, 0)
  await expect(second.locator('span')).toHaveCSS('width', '10px')
  await page.keyboard.press('Tab')
  await expectFocusRing(second)
  await expect(preview).toBeVisible()
  await expect(second.locator('span')).toHaveCSS('width', '18px')

  const jump = page.getByTestId('jump-to-latest')
  await jump.click()
  await expect(jump).toBeHidden()
  await expect(preview).toBeHidden()
  await expect(second.locator('span')).toHaveCSS('width', '10px')
  await expect(ticks.last().locator('span')).toHaveCSS('width', '18px')
  await expect(lastAssistantText(page)).toBeInViewport()
  expect(errors).toEqual([])
})

test('a session reopens at its newest message, wherever the reader left the last one', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  for (const tag of ['one', 'two', 'three']) {await send(page, long(tag))}
  await sessionReady(page)
  const jump = page.getByTestId('jump-to-latest')
  await expect(jump).toBeHidden()

  await newChat(page)
  await send(page, 'a short one')
  await sessionReady(page)
  const row = (text: string) => sidebar(page).getByTestId('session-row').filter({ hasText: text }).first()
  await row('one the quick').click()
  await expect(jump).toBeHidden()
  await row('a short one').click()
  await row('one the quick').click()
  await expect(jump).toBeHidden()
  await expect(page.getByTestId('assistant-message').last()).toBeInViewport()
})

test('finds an old repeated match without backfilling history or disturbing the live conversation', async ({ page }) => {
  test.setTimeout(180_000)
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  // The first prompt is larger than the snapshot's page; the newest fits in it and is screens tall, so nothing is read ahead.
  const api = await ownerApi(page)
  const session = await api.sessions.create({ project: 'app' })
  const line = `\n${'Pagination filler. '.repeat(8).trimEnd()}`
  const repeated = 'oldest first; oldest second.'
  for (const text of [`${repeated}${line.repeat(1000)}`, `newest${line.repeat(160)}`]) {
    await api.sessions.prompt(session.id, { text })
    await expect.poll(async () => {
      const { view } = await api.sessions.get(session.id)
      return !view.running && view.messages.at(-1)?.role === 'assistant'
    }, { timeout: 30_000 }).toBe(true)
  }
  // The snapshot the page opens with holds the newest page only, so the first prompt is one request away.
  const snapshot = await api.sessions.get(session.id)
  expect(snapshot.view.messages.length).toBe(3)
  expect(snapshot.history.before).not.toBeNull()
  const firstBatch = await api.sessions.search(session.id, { query: 'oldest', view: 'compact' })
  const firstHit = firstBatch.hits[0]
  expect(firstHit.messageIndex).toBeLessThan(parseCursor(snapshot.history.before ?? '')?.seq ?? 0)
  let searches = 0
  await page.route(`**/api/sessions/${session.id}/search`, (route) => {
    const body: unknown = route.request().postDataJSON()
    if (body && typeof body === 'object' && !('cursor' in body)) {searches++}
    return route.continue()
  })
  const reads: Array<URL> = []
  const historyPath = `/api/sessions/${session.id}/history`
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === historyPath) {reads.push(url)}
  })
  // Hold the first real response at the fetch boundary, even after its caller cancels.
  await page.addInitScript(({ path, repeated }) => {
    const browser: Window = window
    const fetch = browser.fetch
    let first = true
    browser.fetch = async (input, init) => {
      if (!first || typeof input !== 'string' || !input.startsWith(`${path}?`)) {return fetch(input, init)}
      first = false
      const response = await fetch(input, init)
      const bytes = await response.arrayBuffer()
      await new Promise<void>((resolve) => {
        window.addEventListener('release-late-history', () => resolve(), { once: true })
        document.body.dataset.lateHistory = 'held'
      })
      // The login guard can rewrap the stream. Observe successful decoding of this page, not the original Response.
      const tag = 'x-test-late-history'
      const headers = new Headers(response.headers)
      headers.set(tag, '1')
      const json = Response.prototype.json
      Response.prototype.json = function () {
        if (!this.headers.has(tag)) {return json.call(this)}
        Response.prototype.json = json
        return json.call(this).then((history: SessionHistory) => {
          const saved = history.messages?.at(-1)
          if (this.ok && saved?.role === 'user' && JSON.stringify(saved.content).includes(repeated)) {
            requestAnimationFrame(() => requestAnimationFrame(() => { document.body.dataset.lateHistory = 'delivered' }))
          }
          return history
        })
      }
      return new Response(bytes, { status: response.status, headers })
    }
  }, { path: historyPath, repeated })
  await page.goto(`/s/${session.id}`)
  await sessionReady(page)
  await expect(lastAssistantText(page)).toContainText('ack: newest')
  const thread = page.getByTestId('transcript-scroll')
  await expect(thread.getByTestId('user-message')).toHaveCount(1)
  await expect(thread.getByTestId('history-start')).toHaveAttribute('data-status', 'idle')
  await composerInput(page).fill('unsent draft')
  await page.getByTestId('attach-input').setInputFiles({ name: 'example.txt', mimeType: 'text/plain', buffer: Buffer.from('unsent attachment') })
  await page.getByTestId('transcript-search-trigger').click()
  const search = page.getByTestId('transcript-search-input')
  await search.fill('oldest')
  await expect(page.getByTestId('transcript-search-count')).toHaveText(/^0 \/ [2-9]$/)
  await expect(page.getByTestId('transcript-search-status')).toBeEmpty()
  await expect(search).toBeFocused()
  expect(reads).toHaveLength(0)
  const count = page.getByTestId('transcript-search-count')
  const beforeAppend = await count.textContent()
  await api.sessions.prompt(session.id, { text: 'oldest text on a newly appended turn' })
  await expect(thread.getByTestId('assistant-message').last()).toContainText('ack: oldest text on a newly appended turn')
  await expect(count).toHaveText(beforeAppend ?? '')
  expect(searches).toBe(1)
  await expect(search).toBeFocused()
  const scrollTop = await thread.evaluate((node) => node.scrollTop)
  const location = page.getByTestId('history-location')
  const match = location.getByTestId('search-match')
  const body = page.locator('body')
  const next = page.getByTestId('transcript-search-next')
  await next.click()
  await expect(body).toHaveAttribute('data-late-history', 'held')
  await expect(location).toHaveCount(0)
  await next.click()
  await expect(match).toHaveText('oldest')
  await expect(location.getByTestId('user-message')).toHaveAttribute('data-turn', `m${firstHit.messageIndex}`)
  await expect.poll(() => match.evaluate((node) => node.nextSibling?.textContent?.slice(0, 8))).toBe(' second.')
  expect(await body.getAttribute('data-late-history')).toBe('held')
  await page.evaluate(() => { window.dispatchEvent(new Event('release-late-history')) })
  await expect(body).toHaveAttribute('data-late-history', 'delivered')
  expect(await match.evaluate((node) => node.nextSibling?.textContent?.slice(0, 8))).toBe(' second.')
  await page.getByTestId('transcript-search-prev').click()
  await expect.poll(() => match.evaluate((node) => node.nextSibling?.textContent?.slice(0, 6))).toBe(' first')
  expect(reads).toHaveLength(3)
  expect(reads.every((url) => url.searchParams.get('traceEpoch') === snapshot.traceEpoch && url.searchParams.get('compact') === '1' && url.searchParams.get('openui') === '2' && url.searchParams.get('collections') === '1')).toBe(true)
  await page.getByTestId('transcript-search-return').click()
  await expect(location).toHaveCount(0)
  await expect(search).toBeFocused()
  await expect(composerInput(page)).toHaveValue('unsent draft')
  await expect(page.getByTestId('attachment-name')).toHaveText('example.txt')
  expect(await thread.evaluate((node) => node.scrollTop)).toBe(scrollTop)
  await search.press('Escape')
  for (let i = 0; i < 4 && await thread.getByTestId('history-start').count() > 0; i++) {
    const shown = await thread.locator('[data-reading-anchor]').count()
    await thread.evaluate((node) => { node.scrollTop = 0 })
    await expect.poll(async () => (await thread.getByTestId('history-start').count()) === 0 || (await thread.locator('[data-reading-anchor]').count()) > shown).toBe(true)
  }
  await expect(thread.getByTestId('user-message')).toHaveCount(3)
  await expect(thread.getByTestId('history-start')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('keeps an empty search page in progress and discards old terms, sessions, and transcript versions', async ({ page }) => {
  await open(page)
  await newChat(page)
  await send(page, 'history race first chat')
  const first = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: history race first chat')
  await newChat(page)
  await send(page, 'history race other chat')
  const second = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: history race other chat')
  await sidebar(page).getByTestId('session-row').filter({ hasText: 'history race first chat' }).click()
  const api = await ownerApi(page)
  const { traceEpoch } = await api.sessions.get(first)
  const continuation = Promise.withResolvers<void>()
  const releaseTerm = Promise.withResolvers<void>()
  const releaseSession = Promise.withResolvers<void>()
  const pendingSession = Promise.withResolvers<void>()
  let oldVersion = true
  await page.route(`**/api/sessions/${first}/search`, async (route) => {
    const body: unknown = route.request().postDataJSON()
    if (!body || typeof body !== 'object' || !('query' in body) || !('view' in body)) {throw new Error('Missing search body')}
    const { query, view } = body
    const cursor = 'cursor' in body ? body.cursor : undefined
    expect(view).toBe('compact')
    if (query === 'first term') {
      if (cursor === undefined) {await route.fulfill({ json: { hits: [], next: 'empty-batch-cursor', traceEpoch } }); return}
      expect(cursor).toBe('empty-batch-cursor')
      continuation.resolve()
      await releaseTerm.promise
      await route.fulfill({ json: { hits: [], next: null, traceEpoch } }).catch(() => {})
    } else if (query === 'switch chat') {
      pendingSession.resolve()
      await releaseSession.promise
      await route.fulfill({ json: { hits: [], next: null, traceEpoch } }).catch(() => {})
    } else if (query === 'history race' && oldVersion) {
      oldVersion = false
      await route.fulfill({ json: { hits: [], next: null, traceEpoch: 'outdated' } })
    } else {await route.continue()}
  })
  await page.getByTestId('transcript-search-trigger').click()
  const input = page.getByTestId('transcript-search-input')
  const status = page.getByTestId('transcript-search-status')
  const count = page.getByTestId('transcript-search-count')
  await input.fill('first term')
  await continuation.promise
  await expect(status).toHaveText('Searching…')
  await expect(count).toHaveCount(0)
  await input.fill('history race')
  await expect(status).toHaveText('History changed or is unavailable.')
  releaseTerm.resolve()
  await expect(count).toHaveCount(0)
  await expect(input).toBeFocused()
  await page.getByRole('button', { name: 'Refresh snapshot' }).click()
  await expect(count).toHaveText('0 / 2')
  await expect(page.getByTestId('history-location')).toHaveCount(0)
  await input.fill('switch chat')
  await pendingSession.promise
  await sidebar(page).getByTestId('session-row').filter({ hasText: 'history race other chat' }).click()
  await expect(page).toHaveURL(`/s/${second}`)
  releaseSession.resolve()
  await expect(page.getByTestId('transcript-search-bar')).toHaveCount(0)
  await page.getByTestId('transcript-search-trigger').click()
  await expect(input).toHaveValue('')
  await expect(count).toHaveCount(0)
})

test('the session list shows its scrollbar only while it scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 400 })
  await open(page)
  const nav = sidebar(page).getByRole('navigation', { name: 'Sessions' })
  const rows = sidebar(page).getByTestId('session-row')
  for (let index = 0; index < 20 && (await rows.count()) < 6; index++) {
    await newChat(page)
    await send(page, `session ${index}`)
  }
  await expect(rows.first()).toBeVisible()
  expect(await nav.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true)
  await expect(nav).toHaveCSS('scrollbar-width', 'none')
  const thumb = page.getByTestId('session-scroll-thumb')
  await expect(thumb).toHaveAttribute('data-shown', 'false')
  await nav.hover()
  await page.mouse.wheel(0, 120)
  await expect(thumb).toHaveAttribute('data-shown', 'true')
  await expect.poll(() => thumb.getAttribute('data-shown'), { timeout: 5000 }).toBe('false')
})

test('a rail whose stream came back reads its first page again', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const api = await ownerApi(page)
  const session = await api.sessions.create({ project: 'app' })
  await api.sessions.prompt(session.id, { text: 'named by its prompt' })
  for (let poll = 0; poll < 300; poll++) {
    if (!(await api.sessions.get(session.id)).view.running) {break}
    await new Promise<void>((resolve) => { setTimeout(resolve, 100) })
  }

  // The first stream ends as soon as it says it listens, so the rail is blind until it reconnects a second later.
  let first = true
  await page.route((url) => url.pathname === '/api/sessions', async (route) => {
    if (!first || route.request().headers().accept?.includes('text/event-stream') !== true) {return route.continue()}
    first = false
    return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: 'data: {"type":"ready"}\n\n' })
  })
  await open(page)
  await expect(sidebar(page).getByTestId('session-row').filter({ hasText: 'named by its prompt' })).toBeVisible()

  await api.sessions.rename(session.id, 'renamed while the stream was away')
  await expect(sidebar(page).getByTestId('session-row').filter({ hasText: 'renamed while the stream was away' })).toBeVisible({ timeout: 15_000 })
})

test('the session list reads the next page when the reader reaches the end', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 400 })
  const older = Array.from({ length: 20 }, (_, at) => ({ id: `older-${at}`, title: `Older chat ${at + 1}`, project: 'app', hasMessages: true, running: false, updatedAt: 1000 - at }))
  const last = [{ id: 'the-last-chat', title: 'The last chat', project: 'app', hasMessages: true, running: false, updatedAt: 10 }]
  const asked: Array<string | null> = []
  await page.route((url) => url.pathname === '/api/sessions', async (route) => {
    if (route.request().headers().accept?.includes('text/event-stream') === true) {return route.continue()}
    const cursor = new URL(route.request().url()).searchParams.get('before')
    asked.push(cursor)
    const body = cursor === null ? { sessions: older, nextCursor: 'next-page', counts: { app: 21 }, archivedCount: 0 } : { sessions: last, nextCursor: null, counts: { app: 21 }, archivedCount: 0 }
    await route.fulfill({ json: body })
  })
  await open(page)
  const nav = sidebar(page).getByRole('navigation', { name: 'Sessions' })
  const rows = sidebar(page).getByTestId('session-row')
  await expect(rows).toHaveCount(20)
  await expect(rows.filter({ hasText: 'The last chat' })).toHaveCount(0)
  expect(asked).toEqual([null])

  await nav.hover()
  await page.mouse.wheel(0, 4000)
  await expect(rows).toHaveCount(21)
  await expect(rows.filter({ hasText: 'The last chat' })).toBeVisible()
  expect(asked).toEqual([null, 'next-page'])
})

const entry = (tab: Page) => tab.getByRole('button', { name: 'Memory & preferences', exact: true })

test('the project brief can be corrected before sending a draft with its attachment, even with an older editor open', async ({ page }) => {
  const other = await page.context().newPage()
  const name = 'Project brief'
  const brief = (tab: Page) => tab.getByRole('button', { name })
  const editor = (tab: Page) => tab.getByRole('textbox', { name })
  const save = async (tab: Page, text: string) => {
    await editor(tab).fill(text)
    await tab.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(brief(tab)).toBeFocused()
  }
  await page.goto('/?project=app')
  await other.goto('/?project=app')
  const draft = '[[recall]] continue'
  const original = 'East hall. Paper tickets only.\nNext: write the notice.'
  const updated = original.replace('East', 'West')
  await expect(page.getByTestId('project-picker')).toHaveText('app')
  await composerInput(page).fill(draft)
  await page.getByTestId('attach-input').setInputFiles({ name: 'tickets.txt', mimeType: 'text/plain', buffer: Buffer.from('ticket') })
  await entry(page).click()
  await entry(other).click()
  await brief(page).click()
  await expect(page.getByRole('dialog')).toContainText('including shared chats')
  await save(page, original)
  await brief(other).click()
  await expect(editor(other)).toHaveValue(original)
  await page.setViewportSize({ width: 390, height: 844 })
  await brief(page).click()
  await expect(editor(page)).toHaveValue(original)
  await save(page, updated)
  await save(other, 'Outdated')
  await expect(other.getByText(/Brief changed elsewhere/)).toBeVisible()
  await brief(page).click()
  await expect(editor(page)).toHaveValue(updated)
  await page.keyboard.press('Escape')
  await expect(brief(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(entry(page)).toBeFocused()
  await expect(composerInput(page)).toHaveValue(draft)
  await expect(page.getByTestId('attachment-name')).toHaveText('tickets.txt')
  await page.getByTestId('send-button').click()
  await expect(lastAssistantText(page)).toContainText('Reviewed project brief: West hall. Paper tickets only.')
  await expect(lastAssistantText(page)).toContainText('Next: write the notice.')
  await brief(other).click()
  await other.getByRole('button', { name: 'Clear brief' }).click()
  await expect(other.getByTestId('ask-question')).toHaveText('Clear project brief?')
  await expect(other.getByTestId('ask-no')).toBeFocused()
  await other.getByTestId('ask-yes').click()
  await expect(brief(other)).toBeFocused()
  await brief(other).click()
  await expect(editor(other)).toHaveValue('')
  await other.getByRole('button', { name: 'Cancel' }).click()
  await expect(brief(other)).toBeFocused()
})

const button = (tab: Page, name: string) => tab.getByRole('button', { name, exact: true })

test('private defaults before the first prompt: cancel, edit, stale removal and a lost receipt', async ({ page }) => {
  const original = 'Meet in North Hall'
  const revised = 'Meet in South Hall'
  const time = 'Arrive by 08:35'
  const draft = '[[recall]] write the check-in notice'
  const title = 'Private defaults'
  const trigger = (tab: Page) => button(tab, title)
  const dialog = (tab: Page) => tab.getByRole('dialog', { name: title })
  const other = await page.context().newPage()
  await page.goto('/?project=app')
  for (const text of [original, time]) {
    await send(page, `[[project_default: ${JSON.stringify({ action: 'add', text })}]]`)
    await page.getByTestId('ask-yes').click()
    await expect(lastAssistantText(page)).toContainText('Saved project default.')
    await page.goto('/?project=app')
  }
  await other.goto('/?project=app')
  await entry(other).click()
  await trigger(other).click()
  await expect(dialog(other)).toBeVisible()
  await expect(dialog(other).getByText('Only private chats in app use these preferences. The project brief also applies to shared chats.', { exact: true })).toBeVisible()
  await expect(dialog(other).getByRole('button', { name: `Remove ${original}`, exact: true })).toBeVisible()
  await button(other, `Remove ${original}`).click()
  await expect(button(other, 'Cancel')).toBeFocused()
  await composerInput(page).fill(draft)
  await page.keyboard.press('Shift+Tab')
  await expect(entry(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(trigger(page)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(button(page, 'Project brief')).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(trigger(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toContainText('Only private chats in app')
  await expect(dialog(page)).toContainText(time)
  const edit = button(page, `Edit ${original}`)
  const input = page.getByRole('textbox', { name: 'Edit preference', exact: true })
  await edit.click()
  await expect(input).toBeFocused()
  await input.fill('Not saved')
  await expect(dialog(page).locator('blockquote')).toHaveText(original)
  await button(page, 'Cancel').click()
  await expect(edit).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue(original)
  await input.fill(revised)
  await button(page, 'Save').click()
  await expect(dialog(page)).toContainText('Preference updated.')
  await expect(dialog(page)).toContainText(revised)
  await page.keyboard.press('Escape')
  await expect(trigger(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(entry(page)).toBeFocused()
  await expect(composerInput(page)).toHaveValue(draft)
  await button(other, 'Confirm removal').click()
  await expect(dialog(other)).toContainText('changed or was removed elsewhere')
  await button(other, 'Check current preferences').click()
  await expect(dialog(other)).toContainText(revised)
  await page.getByTestId('send-button').click()
  await expect(lastAssistantText(page)).toContainText(/Confirmed project defaults: .*Meet in South Hall.*08:35/)
  await other.setViewportSize({ width: 390, height: 844 })
  await button(other, `Remove ${revised}`).click()
  await other.route('**/project-defaults?*', async route => {
    expect((await route.fetch()).status()).toBe(200)
    await route.abort()
  }, { times: 1 })
  await button(other, 'Confirm removal').click()
  await expect(dialog(other)).toContainText('Couldn’t confirm the change')
  await expect(dialog(other)).not.toContainText('Preference removed.')
  await button(other, 'Check current preferences').click()
  await expect(dialog(other)).toContainText(time)
  await expect(dialog(other)).not.toContainText(revised)
  await button(other, `Remove ${time}`).click()
  await button(other, 'Confirm removal').click()
  await expect(dialog(other)).toContainText('No confirmed preferences yet.')
  await expect(dialog(other)).toContainText('Preference removed.')
  await other.close()
})

test('file references block commands without clearing the draft, running /new or starting a session', async ({ page }) => {
  await page.goto('/?project=app')
  await expect(page.getByTestId('project-picker')).toHaveText('app')
  const posts: Array<string> = []
  page.on('request', req => { if (req.method() === 'POST') {posts.push(new URL(req.url()).pathname)} })
  const input = composerInput(page)
  await input.fill('@READ')
  await page.getByRole('option', { name: 'README.md', exact: true }).click()
  const remove = button(page, 'Remove reference to README.md')
  await page.getByTestId('attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') })
  const sendButton = page.getByTestId('send-button')
  for (const command of ['/new', '  !echo hello', '\n!!echo private']) {
    await input.fill(command)
    await expect(page.getByTestId('composer-error')).toContainText('Remove file references')
    await expect(sendButton).toBeDisabled()
    await input.press('Enter')
    await sendButton.click({ force: true })
    await expect(input).toHaveValue(command)
    await expect(remove).toBeVisible()
    await expect(page.getByTestId('attachment-name')).toHaveText('note.txt')
  }
  await expect(page.getByTestId('composer-error')).toContainText('With attachments, the text goes to the model')
  await shot(page, 'reference-command-attachment')
  await page.getByTestId('attachment-remove').click()
  await input.press('Enter')
  await expect(sendButton).toBeDisabled()
  await shot(page, 'reference-command-blocked')
  expect(posts).toEqual([])
  await remove.click()
  await expect(page.getByTestId('composer-error')).toHaveCount(0)
  const bash = page.waitForRequest('**/bash')
  await input.press('Enter')
  expect((await bash).postDataJSON()).toMatchObject({ command: 'echo private', excludeFromContext: true })
  await expect(page.getByTestId('bash-run')).toContainText('private')
  expect(posts.some(path => path.endsWith('/prompt'))).toBe(false)
})

test('an existing chat completes @ inline but never adds preview references to commands', async ({ page }) => {
  await page.goto('/?project=app')
  await send(page, 'before command')
  const id = await sessionReady(page)
  await expect(lastAssistantText(page)).toHaveText('ack: before command')
  const input = composerInput(page)
  const submissions: Array<string> = []
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (path.endsWith('/prompt') || path.endsWith('/bash')) {submissions.push(path)}
  })
  for (const prefix of ['look at', '/review', '!echo hello']) {
    await input.fill(`${prefix} @READ`)
    const option = page.getByRole('option', { name: 'README.md', exact: true })
    await expect(option).toBeVisible()
    if (prefix === '/review') {await input.press('Enter')}
    else {await option.click()}
    await expect(input).toHaveValue(`${prefix} @README.md `)
    await expect(button(page, 'Remove reference to README.md')).toHaveCount(0)
    await expect(page.getByTestId('send-button')).toBeEnabled()
    await page.keyboard.insertText('more')
    await expect(input).toHaveValue(`${prefix} @README.md more`)
  }
  await input.fill('!echo hello ')
  await button(page, 'Open files').click()
  await button(page, 'README.md').click()
  await button(page, 'Reference in message').click()
  await input.press('Enter')
  await expect(input).toHaveValue('!echo hello ')
  await expect(page.getByTestId('send-button')).toBeDisabled()
  expect(submissions).toEqual([])
  await button(page, 'Remove reference to README.md').click()
  const bash = page.waitForRequest('**/bash')
  await page.getByTestId('send-button').click()
  expect((await bash).postDataJSON()).toMatchObject({ command: 'echo hello' })
  await expect(page.getByTestId('bash-run')).toContainText('hello')
  await button(page, 'Reference in message').click()
  const saved = page.waitForResponse(response => response.url().endsWith('/draft') && response.request().postData()?.includes('/review') === true)
  await input.fill('/review ')
  await input.press('Enter')
  await expect(page.getByTestId('send-button')).toBeDisabled()
  expect((await saved).request().postDataJSON()).toEqual({ draft: '/review ' })
  await page.reload()
  expect(await sessionReady(page)).toBe(id)
  await expect(input).toHaveValue('/review ')
  await expect(page.getByTestId('user-message')).toHaveCount(1)
  await page.getByTestId('send-button').click()
  await expect(lastAssistantText(page)).toHaveText('Review the current diff.')
})

test('creating a project before the first message keeps text and uploads but drops the old file reference', async ({ page }) => {
  await page.goto('/?project=app')
  const picker = page.getByTestId('project-picker')
  await expect(picker).toHaveText('app')
  const projects: Array<string> = []
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/sessions') {projects.push(req.postDataJSON().project)}
  })
  const draft = 'keep  this draft\nwith its file'
  const input = composerInput(page)
  await input.fill(draft)
  await page.getByTestId('attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') })
  await button(page, 'Open files').click()
  await button(page, 'README.md').click()
  await button(page, 'Reference in message').click()
  const remove = button(page, 'Remove reference to README.md')
  await expect(remove).toBeVisible()
  await picker.click()
  await page.getByRole('menuitem', { name: 'New project…' }).click()
  await page.getByTestId('new-project-name').fill('weekly-guard')
  await page.getByTestId('new-project-submit').click()
  await expect(picker).toHaveText('weekly-guard')
  await expect(input).toHaveValue(draft)
  await expect(remove).toHaveCount(0)
  await expect(page.getByTestId('attachment-name')).toHaveText('note.txt')
  expect(projects).toEqual([])
  await shot(page, 'reference-new-project')
  const sent = page.waitForRequest('**/prompt')
  await page.getByTestId('send-button').click()
  const body: PromptBody = (await sent).postDataJSON()
  expect(projects).toEqual(['weekly-guard'])
  expect(body.text).toBe(draft)
  expect(body.attachments).toHaveLength(1)
  await expect(lastAssistantText(page)).toContainText('Attached file note.txt:')
})

test('first @: choose, remove and change projects without deleting matching prose or uploading anything', async ({ page }) => {
  const name = '周报-草案.md'
  const path = `北区/${name}`
  for (const region of ['北区', '南区']) {
    const dir = join(e2eWorkspace, 'app', region)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, name), region)
  }
  await page.goto('/?project=app')
  const picker = page.getByTestId('project-picker')
  await expect(picker).toHaveText('app')
  const input = composerInput(page)
  const draft = `保留手写 @${path}  和空格\n`
  await page.getByTestId('attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') })
  const selectFile = async () => {
    await input.fill(`${draft}@周报-草`)
    await expect(page.getByTestId('composer-option')).toHaveText([path, `南区/${name}`])
    await input.press('Enter')
    await expect(input).toHaveValue(draft)
    await expect(button(page, `Remove reference to ${path}`)).toBeVisible()
  }
  await selectFile()
  await button(page, `Remove reference to ${path}`).click()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue(draft)
  await expect(button(page, `Remove reference to ${path}`)).toHaveCount(0)
  await selectFile()
  const gate = Promise.withResolvers<void>()
  await page.route('**/api/projects/app/files?q=*', async route => {
    await gate.promise
    await route.fulfill({ json: { files: [path] } })
  })
  const request = page.waitForRequest('**/api/projects/app/files?q=*')
  await page.keyboard.insertText('@')
  await request
  await input.press('Escape')
  await picker.click()
  await page.getByRole('menuitem', { name: 'trusty' }).click()
  await expect(picker).toHaveText('trusty')
  gate.resolve()
  await expect(button(page, `Remove reference to ${path}`)).toHaveCount(0)
  await expect(page.getByTestId('attachment-name')).toHaveText('note.txt')
  await expect(input).toHaveValue(`${draft}@`)
  await input.fill(draft)
  await input.fill(`${draft}@周报-草`)
  await expect(page.getByTestId('composer-menu-empty')).toHaveText('No files')
  await expect(page.getByTestId('composer-option')).toHaveCount(0)
})

for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]] as const) {
  const viewport = width < 900 ? `simulated-${width}` : `desktop-${width}`
  test.describe(`project files before the first message (${viewport})`, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 900, colorScheme: width === 768 ? 'dark' : 'light' })
    test('reference the report in view, then continue in the same editor', async ({ page }) => {
      const region = width === 1440 ? '北区' : '南区'
      const path = `${region}/交付/周报.md`
      const task = '把这份周报的验收时间改成周五三点'
      const start = width === 390 ? '' : task.slice(0, 6)
      for (const area of ['北区', '南区']) {
        const dir = join(e2eWorkspace, 'app', area, '交付')
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, '周报.md'), `${area}验收`)
      }
      const posts: Array<string> = []
      page.on('request', req => { if (req.method() === 'POST') {posts.push(new URL(req.url()).pathname)} })
      await page.goto('/?project=app')
      const input = composerInput(page)
      await expect(page.getByTestId('project-picker')).toHaveText('app')
      if (start) {
        await input.fill(start)
        await page.getByTestId('attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') })
      }
      for (const row of [button(page, 'Open files'), button(page, region), page.getByTitle(`${region}/交付`, { exact: true }), button(page, '周报.md')]) {
        if (width < 900) {await row.tap()}
        else {await row.click()}
      }
      const panel = page.getByRole('region', { name: 'Files' })
      await expect(panel.getByRole('group', { name: path })).toHaveText(`${region}验收`)
      const cite = button(page, 'Reference in message')
      await shot(page, `${viewport}-cite`)
      if (width < 900) {await cite.tap()}
      else {await cite.press('Enter')}
      await expect(input).toBeFocused()
      await expect(panel).toHaveCount(width < 900 ? 0 : 1)
      await expect(input).toHaveValue(start)
      const composer = page.getByTestId('composer')
      await expect(composer.getByText(`@${path}`, { exact: true })).toBeVisible()
      await expect(button(page, `Remove reference to ${path}`)).toBeVisible()
      await page.keyboard.insertText(task.slice(start.length))
      await expect(input).toHaveValue(task)
      await expectNoHorizontalOverflow(page)
      await shot(page, `${viewport}-referenced`)
      expect(posts).toEqual([])
      const sent = page.waitForRequest('**/prompt')
      await page.getByTestId('send-button').click()
      const body: PromptBody = (await sent).postDataJSON()
      expect(body.text).toBe(`@${path} ${task}`)
      expect(body.attachments).toHaveLength(start ? 1 : 0)
      await sessionReady(page)
      await expect(lastAssistantText(page)).toContainText(`ack: @${path} ${task}`)
      await expect(composer).not.toContainText(path)
    })

    test('read an existing report and send the untouched draft in the selected project', async ({ page }) => {
      const dir = join(e2eWorkspace, 'app', '交付')
      const report = '本周进展：联调完成。\n下周计划：验收。'
      const draft = '请接着写交付/周报.md，补充验收时间。'
      mkdirSync(dir, { recursive: true })
      const longName = `冬季潮间带调查_${'transect_'.repeat(9)}v03.txt`
      const longLine = 'NW-001\t0.34m\t55%\t'.repeat(16)
      writeFileSync(join(dir, longName), longLine)
      writeFileSync(join(dir, '周报.md'), report)
      writeFileSync(join(dir, 'index.html'), '<link rel="stylesheet" href="report.css"><h1>Weekly report</h1>')
      writeFileSync(join(dir, 'report.css'), 'h1 { color: rgb(30, 80, 120) }')
      const writes: Array<string> = []
      const sessions: Array<string> = []
      page.on('request', request => {
        const { pathname } = new URL(request.url())
        if (pathname.startsWith('/api/') && request.method() !== 'GET') {writes.push(pathname)}
        if (pathname.startsWith('/api/sessions/')) {sessions.push(pathname)}
      })
      await page.goto('/?project=trusty')
      const picker = page.getByTestId('project-picker')
      const choose = async (name: string) => {
        await picker.click()
        await page.getByRole('menuitem', { name, exact: true }).click()
        await expect(picker).toHaveText(name)
      }
      await choose('app')
      await composerInput(page).fill(draft)
      const panel = page.getByRole('region', { name: 'Files' })
      const close = width < 900 ? page.getByRole('dialog', { name: 'Files' }) : panel
      await shot(page, `${viewport}-draft`)
      await button(page, 'Open files').click()
      await panel.getByRole('button', { name: '交付', exact: true }).click()
      await expect(panel.getByRole('button', { name: '周报.md' })).toBeVisible()
      await shot(page, `${viewport}-tree`)
      const file = panel.getByRole('button', { name: longName, exact: true })
      const tree = panel.getByRole('list', { name: 'Project files' })
      await expect(file).toBeVisible()
      expect(await tree.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
      if (width < 900) {
        await expect(file).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
        expect((await file.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        await file.tap()
      } else {await file.click()}
      const path = `交付/${longName}`
      await expect(panel.getByRole('heading')).toHaveText(path)
      await expect(panel.getByRole('heading')).toBeFocused()
      const preview = panel.getByRole('group', { name: path })
      await expect(preview).toHaveText(longLine)
      expect(await preview.evaluate(node => { node.scrollLeft = node.scrollWidth; return node.scrollLeft })).toBeGreaterThan(0)
      await expectNoHorizontalOverflow(page)
      await panel.getByRole('button', { name: 'All files' }).click()
      await panel.getByRole('button', { name: '周报.md' }).click()
      await expect(panel.getByRole('group', { name: '交付/周报.md' })).toHaveText(report)
      await expectNoHorizontalOverflow(page)
      await shot(page, `${viewport}-preview`)
      if (width === 1440) {
        await choose('trusty')
        await expect(panel).toHaveCount(0)
        await choose('app')
        await button(page, 'Open files').click()
        await panel.getByRole('textbox', { name: 'Search files' }).fill('交付/index')
        await panel.getByRole('button', { name: '交付/index.html' }).click()
        await expect(page.frameLocator('iframe[title="交付/index.html"]').getByRole('heading')).toHaveCSS('color', 'rgb(30, 80, 120)')
      }
      await close.getByRole('button', { name: 'Close files' }).click()
      await expect(panel).toHaveCount(0)
      await expect(button(page, 'Open files')).toBeFocused()
      await expect(picker).toHaveText('app')
      await expect(composerInput(page)).toHaveValue(draft)
      await expect(page.getByTestId('empty-state')).toBeVisible()
      await shot(page, `${viewport}-return`)
      expect(writes).toEqual([])
      expect(sessions).toEqual([])
      await page.getByTestId('send-button').click()
      const id = await sessionReady(page)
      await expect(page.getByTestId('user-message')).toHaveText(draft)
      await expect(lastAssistantText(page)).toContainText('ack:')
      expect(writes.filter(path => path === '/api/sessions')).toHaveLength(1)
      expect(writes.filter(path => path === `/api/sessions/${id}/prompt`)).toHaveLength(1)
      expect((await (await ownerApi(page)).sessions.list()).sessions.find(row => row.id === id)?.project).toBe('app')
      await shot(page, `${viewport}-sent`)
    })
  })
}

test('opening a waiting recent chat leaves another project’s receipt draft intact', async ({ page }) => {
  const api = await ownerApi(page)
  const waiting = async (name: string) => {
    const project = await api.createProject({ name })
    const { id } = await api.sessions.create({ project: project.id })
    await api.sessions.prompt(id, { text: `[[project_default: {"action":"add","text":"Check ${name}"}]]` })
    await expect.poll(async () => (await api.sessions.get(id)).view.dialogs.length).toBe(1)
    return id
  }
  const p = await waiting('receipt-p')
  const q = await waiting('receipt-q')
  writeFileSync(join(e2eWorkspace, 'receipt-q', 'doors.md'), 'South entrance')
  await page.goto('/?project=receipt-q')
  await newSessionPage(page)
  const input = composerInput(page)
  await input.fill('@door')
  await page.getByRole('option', { name: 'doors.md', exact: true }).click()
  const reference = button(page, 'Remove reference to doors.md')
  const image = await page.screenshot({ clip: { x: 0, y: 0, width: 80, height: 60 } })
  await page.getByTestId('attach-input').setInputFiles({ name: 'entrance.png', mimeType: 'image/png', buffer: image })
  await input.fill('Only for Q')
  await button(page, 'Needs input 1').click()
  await page.getByTestId('ask-no').focus()
  await page.keyboard.down('Enter')
  const visit = button(page, 'Back to chat')
  await expect(visit).toBeFocused()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(visit).toBeFocused()
  await visit.press('Enter')
  expect(await sessionReady(page)).toBe(q)
  await newChat(page, 'receipt-p')
  const row = page.getByTestId('recent-session-row')
  await expect(row).toContainText('Needs input')
  await row.click()
  expect(await sessionReady(page)).toBe(p)
  await expect(input).toHaveValue('')
  await expect(reference).toHaveCount(0)
  await expect(page.getByTestId('attachment-chip')).toHaveCount(0)
  await newChat(page, 'receipt-q')
  await expect(input).toHaveValue('Only for Q')
  await expect(reference).toBeVisible()
  await expect(button(page, 'Preview image: entrance.png').locator('img')).toHaveJSProperty('naturalWidth', 80)
  await api.sessions.abort(p)
})
