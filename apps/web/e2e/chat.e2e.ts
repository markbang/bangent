import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { iconNames } from '../../../packages/ui/src/icon-names'

const screenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/chat-ui')
const traceScreenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/tool-trace')
const approvalScreenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/approval')
const composerScreenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/composer')
const sessionScreenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/sessions')
const titleScreenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/titles')
const sendScreenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/send')
const iconScreenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/icons')

function ensureDir(dir: string) {
  try {
    mkdirSync(dir, { recursive: true })
  } catch (error) {
    throw new Error(`Cannot create screenshot directory ${dir}; set CHAT_UI_SCREENSHOT_DIR to a writable path.`, { cause: error })
  }
}

function trackErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`)
  })
  return errors
}

const sessionUrl = /\/s\/session-[A-Za-z0-9_-]+$/

/** Waits for a real `/s/<id>` URL whose session has loaded from the server. */
async function sessionReady(page: Page): Promise<string> {
  await expect(page).toHaveURL(sessionUrl)
  await expect(page.getByTestId('chat-page')).toBeVisible()
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  return new URL(page.url()).pathname.split('/').at(-1)!
}

async function open(page: Page) {
  await page.goto('/', { waitUntil: 'networkidle' })
  return sessionReady(page)
}

/** Creates a server session and waits until its empty route has loaded. */
async function newChat(page: Page): Promise<string> {
  const before = page.url()
  await page.getByTestId('new-chat').click()
  await expect(page).not.toHaveURL(before)
  const id = await sessionReady(page)
  await expect(page.getByTestId('empty-state')).toBeVisible()
  return id
}

async function modelCatalog(page: Page) {
  const view = {
    provider: 'pi', status: 'ready', model: 'alpha/family/one', agentDir: '/data/agent', providers: [],
    models: [{ provider: 'alpha', id: 'family/one' }, { provider: 'beta', id: 'family/one' }],
  }
  await page.route('**/api/settings', (route) => route.fulfill({ json: view }))
  return view
}

async function filesFor(page: Page, query: string): Promise<string[]> {
  const response = await page.request.get(`/api/files?q=${encodeURIComponent(query)}`)
  expect(response.status()).toBe(200)
  return ((await response.json()) as { files: string[] }).files
}

/** Fills until React owns the input (hydrated), then sends with the button. */
async function send(page: Page, text: string) {
  const input = page.getByTestId('composer-input')
  const button = page.getByTestId('send-button')
  await expect(async () => {
    await input.fill(text)
    await expect(button).toBeEnabled({ timeout: 500 })
  }).toPass()
  await button.click()
  await expect(page.getByTestId('user-message').last()).toContainText(text)
}

async function expectNoHorizontalOverflow(page: Page) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(scrollWidth, `scrollWidth ${scrollWidth} must fit innerWidth ${innerWidth}`).toBeLessThanOrEqual(innerWidth)
}

const previewLines = (page: Page) => page.getByTestId('diff-preview').locator(':scope > span')
const panelLines = (page: Page) => page.getByTestId('diff-panel').locator('pre > span')
/** The fake diff has 4 leading metadata lines; the compact preview adds 8 body lines. */
const compactPreviewLines = 4 + 8

async function expectFocusRing(node: Locator) {
  await expect(node).toBeFocused()
  expect(await node.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe('none')
}

const lastAssistantText = (page: Page) => page.getByTestId('assistant-message').last().getByTestId('assistant-text').last()

test.describe.configure({ mode: 'serial' })

test('tool, diff panel, stop/resume and error/retry at 1440x900', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await expectNoHorizontalOverflow(page)

  await send(page, 'diff: update the editor route')
  await expect(lastAssistantText(page)).toHaveText('Updated the editor route.')
  const group = page.getByTestId('tool-group')
  const summary = group.getByTestId('tool-summary')
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await expect(summary).toHaveText(/^1 tool call( · (\d+ms|\d+\.\ds))?$/)
  await summary.focus()
  await page.keyboard.press('Enter')
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  const step = group.getByTestId('tool-step')
  await expect(step).toHaveCount(1)
  await expect(step).toContainText('edit apps/web/src/routes/index.tsx')
  await expect(step).toContainText('+18')
  await expect(step).toContainText('−4')

  const trigger = group.getByTestId('tool-step-trigger')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('tool-step-panel')).toBeVisible()
  await expect(page.getByTestId('diff-open')).toBeVisible()
  await expect(previewLines(page)).toHaveCount(30)
  await expect(page.getByTestId('tool-step-panel')).not.toContainText('const added18 = 18')
  await expectFocusRing(trigger)
  await page.keyboard.press('Space')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('tool-step-panel')).toBeHidden()
  await page.keyboard.press('Space')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(previewLines(page)).toHaveCount(30)
  await expectFocusRing(trigger)

  await page.getByTestId('diff-open').click()
  const panel = page.getByTestId('diff-panel')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('diff --git a/apps/web/src/routes/index.tsx')
  await expect(panel).toContainText('const added18 = 18')
  await expect(panelLines(page)).toHaveCount(40)
  await page.getByTestId('diff-close').click()
  await expect(panel).toBeHidden()

  await send(page, 'interrupt this with a slow answer')
  await expect(page.getByTestId('stop-button')).toBeVisible()
  await expect(lastAssistantText(page)).toContainText('You said:')
  await page.getByTestId('stop-button').click()
  await expect(page.getByTestId('resume-button')).toBeVisible()
  await expect(lastAssistantText(page)).not.toHaveText('You said: interrupt this with a slow answer')
  await page.getByTestId('resume-button').click()
  await expect(lastAssistantText(page)).toHaveText('You said: interrupt this with a slow answer')
  await expect(page.getByTestId('resume-button')).toBeHidden()
  await expect(page.getByTestId('assistant-message')).toHaveCount(2)

  await send(page, 'fail this once')
  await expect(page.getByTestId('retry-button')).toBeVisible()
  await expect(page.getByTestId('chat-status')).toContainText('The stub model failed on purpose.')
  await page.getByTestId('retry-button').click()
  await expect(lastAssistantText(page)).toHaveText('You said: fail this once')
  await expect(page.getByTestId('retry-button')).toBeHidden()

  expect(errors).toEqual([])
})

test('keyboard reaches the composer with a visible focus ring', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)

  const focusedTestId = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null)
  for (let presses = 0; presses < 30 && (await focusedTestId()) !== 'composer-input'; presses++) {
    await page.keyboard.press('Tab')
  }
  const input = page.getByTestId('composer-input')
  await expect(input).toBeFocused()
  expect(await page.getByRole('form', { name: 'Compose message' }).evaluate((node) => getComputedStyle(node).outlineStyle)).not.toBe('none')

  await page.keyboard.type('first line')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('second line')
  await expect(input).toHaveValue('first line\nsecond line')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('user-message').last()).toContainText('first line\nsecond line')
  await expect(input).toHaveValue('')
  await expect(lastAssistantText(page)).toHaveText('You said: first line\nsecond line')

  expect(errors).toEqual([])
})

test('no horizontal overflow at 1440, 768 and 375, with screenshots', async ({ page }) => {
  const errors = trackErrors(page)
  ensureDir(screenshotDir)

  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await send(page, 'diff: update the editor route')
  await expect(lastAssistantText(page)).toHaveText('Updated the editor route.')
  await page.getByTestId('tool-summary').click()
  await page.getByTestId('tool-step-trigger').click()
  await expect(page.getByTestId('tool-step-panel')).toBeVisible()

  for (const [width, height] of [
    [1440, 900],
    [768, 1024],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expectNoHorizontalOverflow(page)

    const input = page.getByTestId('composer-input')
    await input.fill('x'.repeat(2000))
    await expectNoHorizontalOverflow(page)
    const field = await input.evaluate((node) => ({ scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }))
    expect(field.scrollWidth).toBeLessThanOrEqual(field.clientWidth)
    await input.fill('')

    if (width === 375) {
      await expect(previewLines(page)).toHaveCount(compactPreviewLines)
      await expect(page.getByTestId('diff-open')).toBeVisible()
      await page.getByTestId('diff-open').click()
      await expect(page.getByTestId('diff-panel')).toBeVisible()
      await expect(panelLines(page)).toHaveCount(40)
      await expectNoHorizontalOverflow(page)
      await page.getByTestId('diff-close').click()
      await expect(page.getByTestId('diff-panel')).toBeHidden()

      const trigger = page.getByTestId('tool-step-trigger')
      await trigger.click()
      await expect(trigger).toHaveAttribute('aria-expanded', 'false')
      await expect(page.getByTestId('tool-step-panel')).toBeHidden()
      await trigger.click()
      await expect(trigger).toHaveAttribute('aria-expanded', 'true')
      await expect(previewLines(page)).toHaveCount(compactPreviewLines)

      await expect(page.getByTestId('sessions-trigger')).toBeVisible()
      await page.getByTestId('sessions-trigger').click()
      await expect(page.getByTestId('sessions-sheet')).toBeVisible()
      await expectNoHorizontalOverflow(page)
      await page.getByTestId('sessions-close').click()
      await expect(page.getByTestId('sessions-sheet')).toBeHidden()
    } else if (width === 768) {
      await expect(previewLines(page)).toHaveCount(30)
    } else {
      await expect(previewLines(page)).toHaveCount(30)
      await expect(page.getByTestId('sessions-trigger')).toBeHidden()
      await expect(page.getByTestId('conversation-list')).toBeVisible()
    }

    await page.getByTestId('composer-input').blur()
    await page.getByTestId('tool-summary').evaluate((node) => node.scrollIntoView({ block: 'nearest' }))
    await page.screenshot({ path: join(screenshotDir, `chat-ui-${width}.png`) })
  }

  expect(errors).toEqual([])
})

const tracePrompt = 'trace: run the checks'
const traceDone = 'Ran 4 tools.'
const finishedSummary = /^4 tool calls · (\d+ms|\d+\.\ds) · 1 failed$/

async function startTrace(page: Page) {
  await newChat(page)
  await send(page, tracePrompt)
  const group = page.getByTestId('tool-group').last()
  return { group, summary: group.getByTestId('tool-summary') }
}

/** Polls every animation frame, so a short running window is not missed. */
async function waitForSummary(summary: Locator, pattern: RegExp) {
  await summary.evaluate(
    (node, source) =>
      new Promise<void>((resolve) => {
        const regex = new RegExp(source)
        const check = () => (regex.test(node.textContent ?? '') ? resolve() : requestAnimationFrame(check))
        check()
      }),
    pattern.source,
  )
}

async function expectControlsVisiblePanel(summary: Locator, panel: Locator) {
  await expect(panel).toBeVisible()
  const controls = await summary.getAttribute('aria-controls')
  expect(controls).toBeTruthy()
  expect(await panel.getAttribute('id')).toBe(controls)
}

test('a tool trace auto-expands while running, collapses when done, and opens by click and keyboard', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const { group, summary } = await startTrace(page)

  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  const runningIcon = group.getByRole('img', { name: 'Running' })
  await expect(runningIcon).toBeVisible()
  expect(await runningIcon.evaluate((node) => getComputedStyle(node).animationName)).not.toBe('none')
  await expect(summary).toHaveText(/^\d+ tool calls? · (\d+ms|\d+\.\ds) · (bash|read|edit)$/)
  await expect(group.getByTestId('tool-live')).toHaveText(/^Running (bash( bun test| bun run lint)?|read( apps\/web\/src\/chat\/diff-view\.tsx)?|edit( apps\/web\/src\/routes\/index\.tsx)?)$/)
  await waitForSummary(summary, /^4 tool calls · (\d+ms|\d+\.\ds) · bash$/)

  await expect(lastAssistantText(page)).toHaveText(traceDone)
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await expect(group.getByTestId('tool-panel')).toBeHidden()
  await expect(summary).toHaveText(finishedSummary)
  await expect(group.getByTestId('tool-live')).toHaveText(/^4 tool calls finished in (\d+ms|\d+\.\ds) with 1 failure$/)
  await expect(group.getByRole('img', { name: 'Running' })).toHaveCount(0)

  await summary.click()
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  const panel = group.getByTestId('tool-panel')
  await expectControlsVisiblePanel(summary, panel)
  const steps = group.getByTestId('tool-step')
  await expect(steps).toHaveCount(4)
  await expect(steps.nth(0)).toContainText('bash bun test')
  await expect(steps.nth(1)).toContainText('read apps/web/src/chat/diff-view.tsx')
  await expect(steps.nth(2)).toContainText('edit apps/web/src/routes/index.tsx')
  await expect(steps.nth(3)).toContainText('bash bun run lint')
  await expect(group.getByRole('img', { name: 'Done' })).toHaveCount(3)
  await expect(group.getByRole('img', { name: 'Failed' })).toHaveCount(1)
  for (const index of [0, 1, 2, 3]) await expect(steps.nth(index)).toContainText(/\d+ms|\d+\.\ds/)

  const failedStep = group.getByTestId('tool-step-failed')
  await expect(failedStep).toBeVisible()
  await expect(failedStep).toHaveAttribute('aria-expanded', 'false')
  await failedStep.click()
  await expect(steps.nth(3).getByTestId('tool-step-panel')).toContainText('lint: 1 problem')

  const editStep = steps.nth(2).getByTestId('tool-step-trigger')
  await expect(editStep).toHaveAttribute('aria-expanded', 'false')
  await editStep.click()
  const editPanel = steps.nth(2).getByTestId('tool-step-panel')
  await expect(editPanel).toBeVisible()
  await expect(editPanel.getByTestId('diff-preview')).toContainText('diff --git a/apps/web/src/routes/index.tsx')
  await expect(previewLines(page)).toHaveCount(30)
  await editPanel.getByTestId('diff-open').click()
  await expect(page.getByTestId('diff-panel')).toBeVisible()
  await expect(panelLines(page)).toHaveCount(40)
  await page.getByTestId('diff-close').click()
  await expect(page.getByTestId('diff-panel')).toBeHidden()

  await summary.focus()
  await page.keyboard.press('Space')
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await expect(panel).toBeHidden()
  await expectFocusRing(summary)
  await page.keyboard.press('Enter')
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  await expectControlsVisiblePanel(summary, panel)
  await expectFocusRing(summary)

  expect(errors).toEqual([])
})

test('a manual toggle during a run wins over auto-collapse; an untouched run still collapses', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await startTrace(page)
  const group = page.getByTestId('tool-group').first()
  const summary = group.getByTestId('tool-summary')

  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  await expect(group.getByRole('img', { name: 'Running' })).toBeVisible()
  await summary.click()
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await summary.click()
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('stop-button')).toBeVisible()

  await expect(lastAssistantText(page)).toHaveText(traceDone)
  await expect(summary).toHaveText(finishedSummary)
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  await expect(group.getByTestId('tool-panel')).toBeVisible()

  await send(page, tracePrompt)
  const fresh = page.getByTestId('tool-group').nth(1)
  await expect(fresh.getByTestId('tool-summary')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('assistant-message')).toHaveCount(2)
  await expect(lastAssistantText(page)).toHaveText(traceDone)
  await expect(fresh.getByTestId('tool-summary')).toHaveAttribute('aria-expanded', 'false')
  await expect(fresh.getByTestId('tool-panel')).toBeHidden()
  await expect(summary).toHaveAttribute('aria-expanded', 'true')

  expect(errors).toEqual([])
})

test('reduced motion turns the running spinner into a static dot', async ({ page }) => {
  const errors = trackErrors(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const { group } = await startTrace(page)

  await expect(group.getByRole('img', { name: 'Running' })).toBeVisible()
  await expect
    .poll(() =>
      group.evaluate((root) => {
        const icon = root.querySelector('[role="img"][aria-label="Running"]')
        return icon ? getComputedStyle(icon).animationName : 'no running spinner'
      }),
    )
    .toBe('none')
  await expect(lastAssistantText(page)).toHaveText(traceDone)

  expect(errors).toEqual([])
})

test('tool trace screenshots at 1440 and 375 with the summary focused', async ({ page }) => {
  const errors = trackErrors(page)
  ensureDir(traceScreenshotDir)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const { group, summary } = await startTrace(page)
  await expect(lastAssistantText(page)).toHaveText(traceDone)
  await expect(summary).toHaveAttribute('aria-expanded', 'false')

  await summary.focus()
  await page.keyboard.press('Enter')
  await expect(summary).toHaveAttribute('aria-expanded', 'true')

  for (const [width, height] of [
    [1440, 900],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expect(group.getByTestId('tool-panel')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await summary.evaluate((node) => node.scrollIntoView({ block: 'center' }))
    await expectFocusRing(summary)
    await page.screenshot({ path: join(traceScreenshotDir, `tool-trace-${width}.png`) })
  }

  expect(errors).toEqual([])
})

const sidebar = (page: Page) => page.locator('aside').getByTestId('conversation-list')
const activeApprovalRow = (page: Page) => page.locator('[data-testid="approval"][data-active]')

test('deleting a session asks inline; Escape cancels and Enter approves', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const id = await newChat(page)
  const rows = sidebar(page).getByTestId('session-row')
  const before = await rows.count()
  await expect(sidebar(page).locator('[data-testid="session-row"][aria-current="page"]')).toHaveCount(1)
  const others = sidebar(page).locator('[data-testid="session-row"]:not([aria-current])')
  const successor = (await others.count()) > 0 ? await others.first().textContent() : null

  await page.getByTestId('delete-session').click()
  const row = activeApprovalRow(page)
  await expect(row.getByTestId('approval-question')).toHaveText('Delete this session?')
  await expect(row.getByTestId('approval-detail')).toHaveText(`Untitled · ${id}`)
  await expect(page.getByTestId('approval-position')).toHaveCount(0)
  await expect(page.getByTestId('empty-state')).toHaveCount(0)

  const approve = page.getByTestId('approval-approve')
  const cancel = page.getByTestId('approval-cancel')
  await expect(approve).toBeFocused()
  await page.keyboard.press('Tab')
  await expectFocusRing(cancel)
  await page.keyboard.press('Shift+Tab')
  await expectFocusRing(approve)

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('approval-status')).toHaveText('Cancelled')
  await expect(approve).toHaveCount(0)
  await expect(page.getByTestId('approval-live')).toHaveText(`Cancelled: Untitled · ${id}`)
  await expect(rows).toHaveCount(before)
  await expect(page).toHaveURL(new RegExp(`/s/${id}$`))

  await page.getByTestId('delete-session').click()
  await expect(activeApprovalRow(page).getByTestId('approval-question')).toHaveText('Delete this session?')
  await expect(approve).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('approval-live')).toHaveText(`Approved: Untitled · ${id}`)
  await expect(page).not.toHaveURL(new RegExp(`/s/${id}$`))
  await sessionReady(page)
  await expect(rows).toHaveCount(Math.max(before - 1, 1))
  if (successor === null) await expect(page.getByTestId('empty-state')).toBeVisible()
  else await expect(sidebar(page).locator('[data-testid="session-row"][aria-current="page"]')).toHaveText(successor)
  expect((await page.request.get(`/api/sessions/${id}`)).status()).toBe(404)
  await expect(page.getByTestId('approval')).toHaveCount(0)
  await expectNoHorizontalOverflow(page)

  expect(errors).toEqual([])
})

test('a `$ ` command that writes is gated, queued one at a time, and never reaches the model', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  let chatRequests = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/chat')) chatRequests++
  })

  const input = page.getByTestId('composer-input')
  for (const command of ['rm -rf .data', 'git push origin main']) {
    await expect(async () => {
      await input.fill(`$ ${command}`)
      await expect(page.getByTestId('send-button')).toBeEnabled({ timeout: 500 })
    }).toPass()
    await input.press('Enter')
    await expect(input).toHaveValue('')
  }

  const row = activeApprovalRow(page)
  await expect(row).toHaveCount(1)
  await expect(page.getByTestId('approval-approve')).toHaveCount(1)
  await expect(row.getByTestId('approval-question')).toHaveText('Run this command in the sandbox?')
  await expect(row.getByTestId('approval-detail')).toHaveText('rm -rf .data')
  expect(await row.getByTestId('approval-detail').evaluate((node) => getComputedStyle(node).fontFamily)).toContain('monospace')
  await expect(row.getByTestId('approval-position')).toHaveText('1/2')

  await page.getByTestId('approval-cancel').click()
  await expect(page.getByTestId('approval-live')).toHaveText('Cancelled: rm -rf .data')
  await expect(row.getByTestId('approval-detail')).toHaveText('git push origin main')
  await expect(row.getByTestId('approval-position')).toHaveText('2/2')
  await expect(page.getByTestId('approval-approve')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('approval-live')).toHaveText('Approved: git push origin main')
  await expect(page.getByTestId('approval-status')).toHaveText(['Cancelled', 'Approved'])
  await expect(page.getByTestId('user-message')).toHaveCount(0)
  expect(chatRequests).toBe(0)

  const gatedUrl = page.url()
  await page.locator('aside [data-testid="session-row"]:not([aria-current])').first().click()
  await expect(page).not.toHaveURL(gatedUrl)
  await sessionReady(page)
  await expect(page.getByTestId('approval')).toHaveCount(0)

  expect(errors).toEqual([])
})

test('pausing the sandbox: approval screenshots at 1440 and 375', async ({ page }) => {
  const errors = trackErrors(page)
  ensureDir(approvalScreenshotDir)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)

  const pause = sidebar(page).getByTestId('pause-sandbox')
  await expect(sidebar(page).getByTestId('sandbox-state')).toHaveText('Running')
  await pause.focus()
  await page.keyboard.press('Enter')
  const row = activeApprovalRow(page)
  await expect(row.getByTestId('approval-question')).toHaveText('Pause this sandbox?')
  await expect(row.getByTestId('approval-detail')).toHaveText(/^Untitled · session-/)
  const approve = page.getByTestId('approval-approve')
  await expectFocusRing(approve)
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: join(approvalScreenshotDir, 'approval-1440-pending.png') })

  await page.setViewportSize({ width: 375, height: 812 })
  await expectNoHorizontalOverflow(page)
  await expectFocusRing(approve)
  await page.screenshot({ path: join(approvalScreenshotDir, 'approval-375-pending.png') })

  await page.keyboard.press('Enter')
  await expect(page.getByTestId('approval-status')).toHaveText('Approved')
  await expect(page.getByTestId('approval-live')).toHaveText(/^Approved: Untitled · session-/)
  await expect(sidebar(page).getByTestId('sandbox-state')).toHaveText('Paused')
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: join(approvalScreenshotDir, 'approval-375-approved.png') })

  await page.setViewportSize({ width: 1440, height: 900 })
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: join(approvalScreenshotDir, 'approval-1440-approved.png') })

  expect(errors).toEqual([])
})

test('reduced motion: the approval row has no transition', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await page.getByTestId('delete-session').click()
  const row = activeApprovalRow(page)
  await expect(row).toBeVisible()
  for (const node of [row, page.getByTestId('approval-stack')]) {
    const motion = await node.evaluate((element) => {
      const style = getComputedStyle(element)
      return { transition: style.transitionDuration, animation: style.animationName }
    })
    expect(motion).toEqual({ transition: '0s', animation: 'none' })
  }
})

const composerInput = (page: Page) => page.getByTestId('composer-input')
const composerMenu = (page: Page) => page.getByTestId('composer-menu')
const composerOptions = (page: Page) => page.getByTestId('composer-option')

/** Waits until React owns the composer, then leaves it empty and focused. */
async function readyComposer(page: Page) {
  const input = composerInput(page)
  await expect(async () => {
    await input.fill('x')
    await expect(page.getByTestId('send-button')).toBeEnabled({ timeout: 500 })
  }).toPass()
  await input.fill('')
  await input.focus()
  return input
}

const caretOf = (input: Locator) => input.evaluate((node: HTMLTextAreaElement) => node.selectionStart)

/** An option's text with `✓` appended where its check icon is drawn. */
const optionText = (option: Locator) =>
  option.evaluate((node) => `${node.textContent ?? ''}${node.querySelector('[data-testid="composer-option-check"] svg') ? '✓' : ''}`)
const optionTexts = (options: Locator) =>
  options.evaluateAll((nodes) =>
    nodes.map((node) => `${node.textContent ?? ''}${node.querySelector('[data-testid="composer-option-check"] svg') ? '✓' : ''}`),
  )

test('@ lists files and sessions above the input; ArrowDown + Enter inserts a reference', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const input = await readyComposer(page)
  const all = await filesFor(page, '')
  const chat = await filesFor(page, 'CHAT')
  expect(all.length).toBeGreaterThan(0)
  expect(chat.length).toBeGreaterThan(1)

  await input.pressSequentially('see @')
  await expect(composerMenu(page)).toBeVisible()
  await expect.poll(() => optionText(composerOptions(page).first())).toBe(`${all[0]}✓`)
  const session = composerOptions(page).filter({ hasText: 'Untitled' }).first()
  await expect(session).toBeVisible()
  const fileFont = await composerOptions(page).first().evaluate((node) => getComputedStyle(node.firstElementChild!).fontFamily)
  const sessionFont = await session.evaluate((node) => getComputedStyle(node.firstElementChild!).fontFamily)
  expect(fileFont).toContain('monospace')
  expect(sessionFont).not.toContain('monospace')

  await input.pressSequentially('CHAT')
  await expect.poll(() => optionTexts(composerOptions(page))).toEqual([`${chat[0]}✓`, ...chat.slice(1)])
  await expect(input).toHaveAttribute('aria-expanded', 'true')
  const listboxId = await input.getAttribute('aria-controls')
  expect(listboxId).toBeTruthy()
  await expect(page.locator(`[id="${listboxId}"]`)).toHaveAttribute('role', 'listbox')

  await page.keyboard.press('ArrowDown')
  const selected = page.locator('[data-testid="composer-option"][data-selected="true"]')
  await expect.poll(() => optionText(selected)).toBe(`${chat[1]}✓`)
  await expect(selected).toHaveAttribute('aria-selected', 'true')
  await expect(selected.getByTestId('composer-option-check').locator('svg')).toBeVisible()
  await expect(page.getByTestId('composer-option-check')).toHaveCount(1)
  expect(await input.getAttribute('aria-activedescendant')).toBe(await selected.getAttribute('id'))
  await expect(input).toBeFocused()

  await page.keyboard.press('Enter')
  const inserted = `see @${chat[1]} `
  await expect(input).toHaveValue(inserted)
  expect(await caretOf(input)).toBe(inserted.length)
  await expect(composerMenu(page)).toHaveCount(0)
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('user-message')).toHaveCount(0)

  await input.pressSequentially('and@')
  await expect(composerMenu(page)).toHaveCount(0)
  await input.pressSequentially(' @foo/')
  await expect(composerMenu(page)).toHaveCount(0)

  await input.fill('ask ')
  await input.pressSequentially('@UNTITL')
  await expect.poll(() => optionText(composerOptions(page).first())).toBe('Session · Untitled✓')
  await page.keyboard.press('Tab')
  await expect(input).toHaveValue('ask @Untitled ')
  expect(await caretOf(input)).toBe('ask @Untitled '.length)
  await expect(input).toBeFocused()
  await expect(composerMenu(page)).toHaveCount(0)
  await expect(page.getByTestId('user-message')).toHaveCount(0)

  expect(errors).toEqual([])
})

test('@ queries the real file API: a root file is listed, nonsense shows No files', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const input = await readyComposer(page)
  const agents = await filesFor(page, 'AGENTS')
  expect(agents).toContain('AGENTS.md')

  const query = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/files' && new URL(response.url()).searchParams.get('q') === 'AGENTS')
  await input.pressSequentially('@AGENTS')
  expect((await query).status()).toBe(200)
  await expect.poll(() => optionTexts(composerOptions(page))).toEqual([`${agents[0]}✓`, ...agents.slice(1)])
  await expect(composerOptions(page).filter({ hasText: /^AGENTS\.md/ })).toHaveCount(1)

  await input.fill('')
  await input.pressSequentially('@zzqx-no-such-file')
  const empty = page.getByRole('listbox', { name: 'References' })
  await expect(empty.getByRole('option', { name: 'No files' })).toBeDisabled()
  await expect(input).toHaveAttribute('aria-controls', (await empty.getAttribute('id'))!)
  await expect(composerOptions(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(composerMenu(page)).toHaveCount(0)
  await expect(input).toBeFocused()

  expect(errors).toEqual([])
})

test('/ lists commands; /clear clears, /pause asks inline, /resume runs the sandbox again', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const input = await readyComposer(page)

  await input.pressSequentially('/')
  await expect.poll(() => optionTexts(composerOptions(page))).toEqual(['/model✓', '/clear', '/pause', '/resume'])
  await input.pressSequentially('cl')
  await expect.poll(() => optionTexts(composerOptions(page))).toEqual(['/clear✓'])
  await page.keyboard.press('Tab')
  await expect(input).toHaveValue('')
  await expect(composerMenu(page)).toHaveCount(0)

  await input.pressSequentially('/zz')
  await expect(page.getByTestId('composer-menu-empty')).toBeVisible()
  await input.fill('')

  await input.pressSequentially('/pa')
  await expect.poll(() => optionTexts(composerOptions(page))).toEqual(['/pause✓'])
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('')
  await expect(activeApprovalRow(page).getByTestId('approval-question')).toHaveText('Pause this sandbox?')
  await page.getByTestId('approval-approve').click()
  await expect(sidebar(page).getByTestId('sandbox-state')).toHaveText('Paused')

  await input.focus()
  await input.pressSequentially('/re')
  await page.keyboard.press('ArrowUp')
  await expect.poll(() => optionText(page.locator('[data-testid="composer-option"][data-selected="true"]'))).toBe('/resume✓')
  await page.keyboard.press('Enter')
  await expect(composerMenu(page)).toHaveCount(0)
  await expect(sidebar(page).getByTestId('sandbox-state')).toHaveText('Running')
  await expect(page.getByTestId('user-message')).toHaveCount(0)

  expect(errors).toEqual([])
})

test('/model and the model button use the settings catalog and send this chat’s selection', async ({ page }) => {
  const errors = trackErrors(page)
  const view = await modelCatalog(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const input = await readyComposer(page)
  const button = page.getByTestId('model-button')
  await expect(button).toHaveText('family/one · alpha')
  await expect(button).toHaveAccessibleName('Choose model: family/one · alpha')
  await expect(button).toHaveAttribute('aria-haspopup', 'dialog')
  await expect(button).toHaveAttribute('aria-expanded', 'false')

  await input.pressSequentially('/mo')
  await expect.poll(() => optionTexts(composerOptions(page))).toEqual(['/model✓'])
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('')
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  const list = page.getByRole('listbox', { name: 'Models' })
  const search = page.getByRole('combobox', { name: 'Search models' })
  await expect(search).toBeFocused()
  await expect(list.getByRole('option')).toHaveCount(3)
  await expect(list.getByRole('option', { name: /Follow default.*family\/one.*alpha/ })).toBeVisible()
  await expect(list.getByRole('option', { name: 'family/one alpha', exact: true })).toBeVisible()
  await expect(list.getByRole('option', { name: 'family/one beta', exact: true })).toBeVisible()
  await search.press('ArrowUp')
  await expect(list.getByRole('option', { selected: true })).toContainText('Follow default')
  await search.press('Enter')
  await expect(button).toHaveText('family/one · beta')
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await expect(input).toBeFocused()

  const request = page.waitForRequest((candidate) => candidate.method() === 'POST' && new URL(candidate.url()).pathname === '/api/chat')
  await send(page, 'which model')
  expect((await request).postDataJSON()).toMatchObject({ model: 'beta/family/one' })
  await expect(lastAssistantText(page)).toHaveText('You said: which model')

  view.models.push({ provider: 'beta', id: 'new' })
  view.model = 'beta/new'
  await button.click()
  await expect(list.getByRole('option', { selected: true })).toHaveAccessibleName('family/one beta')
  await list.getByRole('option', { name: /Follow default.*new/ }).click()
  await expect(button).toHaveText('new · beta')
  await expect(input).toBeFocused()
  view.model = 'alpha/family/one'
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(button).toHaveText('family/one · alpha')

  expect(errors).toEqual([])
})

test('model search matches abbreviated IDs without sending or editing the message draft', async ({ page }) => {
  const view = await modelCatalog(page)
  view.models = [{ provider: 'cpa', id: 'gpt-6.2-astra' }, { provider: 'cpa', id: 'gpt-6.2-sol' }]
  view.model = 'cpa/gpt-6.2-sol'
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const draft = await readyComposer(page)
  const text = '保留草稿，including its selection.'
  await draft.fill(text)
  await draft.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(2, 5))
  const posts: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/chat') posts.push(r.url()) })
  const trigger = page.getByTestId('model-button')
  await trigger.click()
  const search = page.getByRole('combobox', { name: 'Search models' })
  await search.fill('g62a')
  const list = page.getByRole('listbox', { name: 'Models' })
  await expect(list.getByRole('option', { name: 'GPT 6.2 Astra', exact: true })).toBeVisible()
  await expect(list.getByRole('option')).toHaveCount(1)
  await search.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true })
  await expect(search).toBeFocused()
  await expect(trigger).toHaveText('GPT 6.2 Sol')
  await search.press('Enter')
  await expect(trigger).toHaveText('GPT 6.2 Astra')
  await expect(draft).toHaveValue(text)
  await trigger.click()
  await expect(search).toHaveValue('')
  await search.fill('no-such-model')
  await expect(page.getByText('No matching models', { exact: true })).toBeVisible()
  await search.press('Enter')
  await expect(trigger).toHaveText('GPT 6.2 Astra')
  await search.press('Escape')
  await expect(search).toBeHidden()
  await expect(draft).toHaveValue(text)
  expect(await draft.evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd])).toEqual([2, 5])
  expect(posts).toEqual([])
  await expectNoHorizontalOverflow(page)
})

test('an older chat follows the platform default without losing its draft', async ({ page, baseURL }) => {
  const view = await modelCatalog(page)
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'bangent_csrf')!
  const headers = { origin: new URL(baseURL!).origin, 'x-csrf-token': csrf.value }
  const create = await page.request.post('/api/sessions', { headers })
  expect(create.status()).toBe(201)
  const { session } = await create.json()
  const legacy = { messages: [], model: 'gpt-5.1', draft: 'keep my draft' }
  expect((await page.request.put(`/api/sessions/${session.id}`, { headers, data: legacy })).ok()).toBe(true)
  await page.goto(`/s/${session.id}`)
  await expect(page.getByTestId('model-button')).toHaveText('family/one · alpha')
  await expect(composerInput(page)).toHaveValue(legacy.draft)
  await page.goto('/settings')
  await expect(page.getByTestId('settings-model')).toHaveValue(view.model)
})

test('the picker shows the reported model name and effective token window but sends the canonical key', async ({ page }) => {
  const models = [{ provider: 'lab', id: 'editor-v1', name: 'Editor One', contextWindow: 96000 }, { provider: 'lab', id: 'unknown' }]
  await page.route('**/api/settings', (route) => route.fulfill({ json: { provider: 'pi', status: 'ready', model: 'lab/unknown', models, providers: [], agentDir: '/data/agent' } }))
  await open(page)
  await newChat(page)
  const button = page.getByTestId('model-button')
  await button.click()
  const list = page.getByRole('listbox', { name: 'Models' })
  const known = list.getByRole('option', { name: 'Editor One', exact: true })
  await expect(known).toHaveAccessibleDescription('Effective context: 96,000 tokens')
  await expect(known.getByText('96,000', { exact: true })).toBeVisible()
  await expect(list.getByRole('option', { name: 'unknown', exact: true })).toHaveAccessibleDescription('Context window not reported')
  await known.click()
  await expect(button).toHaveText('Editor One')
  const request = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/chat')
  await send(page, 'Name and ID are different')
  expect((await request).postDataJSON().model).toBe('lab/editor-v1')
})

test('the empty writing line opens above its tools without replacing the focused draft', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const draft = composerInput(page)
  const attach = page.getByTestId('attach-button')
  const model = page.getByTestId('model-button')
  const send = page.getByTestId('send-button')
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(draft).toHaveValue('')
    const line = (await draft.boundingBox())!
    const action = (await send.boundingBox())!
    expect(line.y).toBeLessThan(action.y + action.height)
    expect(line.y + line.height).toBeGreaterThan(action.y)
    const attachBox = (await attach.boundingBox())!
    expect(line.x + line.width).toBeLessThanOrEqual(attachBox.x)
    if (width < 768) {
      for (const target of [action, attachBox, (await model.boundingBox())!]) expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(44)
    }
    await draft.pressSequentially('a')
    await expect(draft).toBeFocused()
    await expect(send).toBeEnabled()
    const writing = (await draft.boundingBox())!
    expect(writing.width).toBeGreaterThan(line.width)
    expect(writing.y + writing.height).toBeLessThanOrEqual((await attach.boundingBox())!.y + 1)
    await draft.press('Tab')
    await expect(attach).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(model).toBeFocused()
    await draft.fill('')
    await expect(send).toBeDisabled()
    await expectNoHorizontalOverflow(page)
  }
})

test('a reader using double-size text can pick a model at 320px without losing the writing line', async ({ page }) => {
  await modelCatalog(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  await page.setViewportSize({ width: 320, height: 844 })
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
  const picker = page.getByTestId('model-button')
  await picker.click()
  await page.getByRole('option', { name: 'family/one beta', exact: true }).click()
  await expect(picker).toHaveText('family/one · beta')
  await composerInput(page).fill('large text works')
  await expect(page.getByTestId('send-button')).toBeEnabled()
  await expectNoHorizontalOverflow(page)
})

test('Shift+Enter keeps a newline; past six lines the field scrolls and a long paste stays inside it', async ({ page }) => {
  const errors = trackErrors(page)
  for (const [width, height] of [
    [1440, 900],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page)
    await newChat(page)
    await page.setViewportSize({ width, height })
    const input = await readyComposer(page)
    const footerTop = async () => (await page.locator('footer').boundingBox())!.y

    await input.pressSequentially('line 1')
    await page.keyboard.press('Shift+Enter')
    await input.pressSequentially('line 2')
    await expect(input).toHaveValue('line 1\nline 2')
    for (let line = 3; line <= 6; line++) {
      await page.keyboard.press('Shift+Enter')
      await input.pressSequentially(`line ${line}`)
    }
    const six = await input.evaluate((node) => ({ scroll: node.scrollHeight, client: node.clientHeight, offset: node.offsetHeight }))
    expect(six.scroll).toBeLessThanOrEqual(six.client)
    const sixLinesTop = await footerTop()

    for (let line = 7; line <= 8; line++) {
      await page.keyboard.press('Shift+Enter')
      await input.pressSequentially(`line ${line}`)
    }
    const eight = await input.evaluate((node) => ({ scroll: node.scrollHeight, client: node.clientHeight, offset: node.offsetHeight }))
    expect(eight.scroll).toBeGreaterThan(eight.client)
    expect(eight.offset).toBe(six.offset)
    expect(await footerTop()).toBe(sixLinesTop)
    await expect(page.getByTestId('user-message')).toHaveCount(0)

    await input.fill('')
    await page.keyboard.insertText(`${'pasted-without-spaces-'.repeat(200)}\n${'word '.repeat(400)}`)
    const pasted = await input.evaluate((node) => ({ scroll: node.scrollHeight, client: node.clientHeight, offset: node.offsetHeight, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }))
    expect(pasted.offset).toBe(six.offset)
    expect(pasted.scroll).toBeGreaterThan(pasted.client)
    expect(pasted.scrollWidth).toBeLessThanOrEqual(pasted.clientWidth)
    expect(await footerTop()).toBe(sixLinesTop)
    expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0)
    await expectNoHorizontalOverflow(page)
  }

  expect(errors).toEqual([])
})

test('Escape closes the @ list and the model list and returns focus to the input', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const input = await readyComposer(page)

  await input.pressSequentially('@')
  await expect(composerMenu(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(composerMenu(page)).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('@')
  await input.pressSequentially('doc')
  await expect(composerMenu(page)).toHaveCount(0)
  await input.fill('')

  await input.fill('keep this draft')
  await page.getByTestId('model-button').click()
  const picker = page.getByRole('dialog', { name: 'Models' })
  await expect(picker).toBeVisible()
  await expect(picker.getByRole('status')).toHaveText('No models configured')
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('keep this draft')
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await expect(input).toBeFocused()
  await input.fill('')

  expect(errors).toEqual([])
})

test('Enter during IME composition does not send', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const input = await readyComposer(page)
  const compose = (type: 'compositionstart' | 'compositionend') =>
    input.evaluate((node, eventType) => node.dispatchEvent(new CompositionEvent(eventType, { bubbles: true, data: '你好' })), type)

  await input.pressSequentially('ni hao')
  await compose('compositionstart')
  await page.keyboard.press('Enter')
  await expect(input).not.toHaveValue('')
  await page.waitForTimeout(200)
  await expect(page.getByTestId('user-message')).toHaveCount(0)

  await compose('compositionend')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('user-message').last()).toContainText('ni hao')
  await expect(input).toHaveValue('')

  expect(errors).toEqual([])
})

test('dictation renders only when the browser has speech recognition, and records without motion', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    const scope = window as unknown as Record<string, unknown>
    delete scope.SpeechRecognition
    delete scope.webkitSpeechRecognition
  })
  await open(page)
  await readyComposer(page)
  await expect(page.getByTestId('dictate-button')).toHaveCount(0)

  await page.addInitScript(() => {
    class FakeRecognition {
      onend: (() => void) | null = null
      start() {
        ;(window as unknown as { dictation: FakeRecognition }).dictation = this
      }
      stop() {
        this.onend?.()
      }
    }
    ;(window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition
  })
  await open(page)
  const input = await readyComposer(page)
  const button = page.getByTestId('dictate-button')
  await expect(button).toHaveAccessibleName('Dictate')
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  await expect(input).toHaveAttribute('placeholder', 'Message')
  await input.fill('note')

  await button.click()
  await expect(button).toHaveAccessibleName('Stop dictation')
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await expect(input).toHaveAttribute('placeholder', 'Listening…')
  const dot = button.getByTestId('dictate-dot')
  await expect(dot).toBeVisible()
  for (const node of [dot, button]) {
    expect(await node.evaluate((element) => getComputedStyle(element).animationName)).toBe('none')
  }

  await page.evaluate(() => {
    const recognition = (window as unknown as { dictation: { onresult: (event: unknown) => void } }).dictation
    recognition.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'from my voice' } }] })
  })
  await expect(input).toHaveValue('note from my voice')

  await button.click()
  await expect(button).toHaveAccessibleName('Dictate')
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  await expect(input).toHaveAttribute('placeholder', 'Message')

  expect(errors).toEqual([])
})

test('reference suggestions stay above the editor without covering the writing or its controls', async ({ page }) => {
  const errors = trackErrors(page)
  ensureDir(composerScreenshotDir)

  for (const [width, height] of [
    [1440, 900],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width, height })
    await open(page)
    const input = await readyComposer(page)
    await input.pressSequentially('Look at @')
    const menu = composerMenu(page)
    await expect(menu).toBeVisible()
    await expect(composerOptions(page).filter({ hasText: /^AGENTS\.md/ })).toHaveCount(1)
    const nextLabel = await composerOptions(page).nth(1).innerText()
    await page.keyboard.press('ArrowDown')
    const selected = page.locator('[data-testid="composer-option"][data-selected="true"]')
    await expect.poll(() => optionText(selected)).toBe(`${nextLabel}✓`)
    await expect(selected.getByTestId('composer-option-check').locator('svg')).toBeVisible()

    const menuBox = (await menu.boundingBox())!
    const editor = page.getByRole('form', { name: 'Compose message' })
    const editorBox = (await editor.boundingBox())!
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(editorBox.y)
    expect(Math.abs(menuBox.x - editorBox.x)).toBeLessThanOrEqual(1)
    await expect(selected).toBeInViewport()
    await expect(editor.getByRole('button', { name: 'Send' })).toBeInViewport({ ratio: 1 })
    await expect(input).toBeFocused()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: join(composerScreenshotDir, `composer-${width}.png`) })
  }

  expect(errors).toEqual([])
})

test('attachments: pick or paste files, remove a chip, and send a file part with the message', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const input = await readyComposer(page)
  await expect(page.getByTestId('send-button')).toBeDisabled()

  await page.getByTestId('attach-input').setInputFiles([
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello from a file') },
    { name: 'drop-me.txt', mimeType: 'text/plain', buffer: Buffer.from('gone') },
  ])
  await expect(page.getByTestId('attachment-name')).toHaveText(['notes.txt', 'drop-me.txt'])
  const remove = page.getByTestId('attachment-remove').nth(1)
  await expect(remove).toHaveAttribute('aria-label', 'Remove drop-me.txt')
  await remove.click()
  await expect(page.getByTestId('attachment-chip')).toHaveCount(1)
  await expect(page.getByTestId('send-button')).toBeEnabled()

  await input.evaluate((node) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['pasted'], 'pasted.txt', { type: 'text/plain' }))
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  })
  await expect(page.getByTestId('attachment-name')).toHaveText(['notes.txt', 'pasted.txt'])
  await expect(input).toHaveValue('')

  const id = new URL(page.url()).pathname.split('/').at(-1)!
  const request = page.waitForRequest((candidate) => candidate.method() === 'POST' && new URL(candidate.url()).pathname === '/api/chat')
  const response = page.waitForResponse((candidate) => new URL(candidate.url()).pathname === '/api/chat')
  const saved = page.waitForResponse((candidate) => {
    const sent = candidate.request()
    if (sent.method() !== 'PUT' || new URL(candidate.url()).pathname !== `/api/sessions/${id}`) return false
    return JSON.stringify(sent.postDataJSON()).includes('Nothing to answer.')
  })
  await page.getByTestId('send-button').click()
  const body = (await request).postDataJSON() as { messages: { role: string; parts: { type: string; filename?: string; url?: string }[] }[] }
  const files = body.messages.at(-1)!.parts.filter((part) => part.type === 'file')
  expect(files.map((part) => part.filename)).toEqual(['notes.txt', 'pasted.txt'])
  for (const file of files) expect(file.url).toMatch(new RegExp(`^/api/sessions/${id}/attachments/[0-9a-f-]{36}$`))
  expect((await response).status()).toBe(200)
  await expect(page.getByTestId('user-message').last().getByTestId('user-attachment')).toHaveText(['notes.txt', 'pasted.txt'])
  await expect(page.getByTestId('attachment-chip')).toHaveCount(0)
  await expect(lastAssistantText(page)).toHaveText('Nothing to answer.')
  await expect(page.getByTestId('composer-error')).toHaveCount(0)
  expect((await saved).status()).toBe(200)

  await page.reload({ waitUntil: 'networkidle' })
  expect(await sessionReady(page)).toBe(id)
  await expect(page.getByTestId('user-message').last().getByTestId('user-attachment')).toHaveText(['notes.txt', 'pasted.txt'])
  const served = await page.request.get(files[0]!.url!)
  expect(served.status()).toBe(200)
  expect(await served.text()).toBe('hello from a file')
  expect(await (await page.request.get(files[1]!.url!)).text()).toBe('pasted')

  expect(errors).toEqual([])
})

test('an attachment over 10 MB shows a composer error and sends nothing', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const input = await readyComposer(page)
  await input.fill('read this')
  await page.getByTestId('attach-input').setInputFiles([
    { name: 'big.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) },
  ])
  await expect(page.getByTestId('attachment-name')).toHaveText(['big.bin'])
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('composer-error')).toHaveText('big.bin is 10.0 MB; the maximum is 10 MB.')
  await expect(page.getByTestId('composer-error')).toHaveAttribute('role', 'alert')
  await expect(page.getByTestId('user-message')).toHaveCount(0)
  await expect(input).toHaveValue('read this')
  await expect(page.getByTestId('attachment-chip')).toHaveCount(1)

  await page.getByTestId('attachment-remove').click()
  await expect(page.getByTestId('composer-error')).toHaveCount(0)

  expect(errors).toEqual([])
})

test('the editor offers Send for a nonempty draft and Stop in its place while streaming', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const input = await readyComposer(page)
  const editor = page.getByRole('form', { name: 'Compose message' })
  const button = editor.getByRole('button', { name: 'Send', exact: true })
  await expect(button).toBeDisabled()
  ensureDir(sendScreenshotDir)
  await page.screenshot({ path: join(sendScreenshotDir, 'send-disabled-1440.png'), fullPage: true })

  await input.fill('slow answer please')
  await expect(button).toBeEnabled()
  const sendBox = (await button.boundingBox())!
  await page.screenshot({ path: join(sendScreenshotDir, 'send-enabled-1440.png'), fullPage: true })

  await page.keyboard.press('Enter')
  const stop = editor.getByRole('button', { name: 'Stop', exact: true })
  await expect(stop).toBeVisible()
  const stopBox = (await stop.boundingBox())!
  expect([stopBox.width, stopBox.height]).toEqual([sendBox.width, sendBox.height])
  await stop.click()
  await expect(page.getByTestId('resume-button')).toBeVisible()

  expect(errors).toEqual([])
})

test('a session lives at /s/<id> and keeps messages, draft and model across reloads', async ({ page }) => {
  const errors = trackErrors(page)
  ensureDir(sessionScreenshotDir)
  await modelCatalog(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const landed = await open(page)
  await page.reload({ waitUntil: 'networkidle' })
  expect(await sessionReady(page)).toBe(landed)

  const id = await newChat(page)
  expect(id).not.toBe(landed)
  await send(page, 'persist me')
  await expect(lastAssistantText(page)).toHaveText('You said: persist me')
  await page.getByTestId('model-button').click()
  await page.getByRole('listbox', { name: 'Models' }).getByRole('option', { name: 'family/one beta', exact: true }).click()
  await expect(page.getByTestId('model-button')).toHaveText('family/one · beta')

  const draft = 'a draft that survives'
  const saved = page.waitForResponse((response) => {
    const request = response.request()
    if (request.method() !== 'PUT' || new URL(response.url()).pathname !== `/api/sessions/${id}`) return false
    return (request.postDataJSON() as { draft?: string }).draft === draft
  })
  await composerInput(page).fill(draft)
  expect((await saved).status()).toBe(200)

  await page.reload({ waitUntil: 'networkidle' })
  expect(await sessionReady(page)).toBe(id)
  await expect(page.getByTestId('user-message')).toHaveText(['persist me'])
  await expect(lastAssistantText(page)).toHaveText('You said: persist me')
  await expect(composerInput(page)).toHaveValue(draft)
  await expect(page.getByTestId('model-button')).toHaveText('family/one · beta')
  await expect(sidebar(page).locator('[data-testid="session-row"][aria-current="page"]')).toHaveCount(1)

  await page.goto('/', { waitUntil: 'networkidle' })
  expect(await sessionReady(page)).toBe(id)
  await expect(composerInput(page)).toHaveValue(draft)

  const missing = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/sessions/session-does-not-exist')
  await page.goto('/s/session-does-not-exist', { waitUntil: 'networkidle' })
  expect((await missing).status()).toBe(404)
  expect(await sessionReady(page)).toBe(id)
  expect(errors.splice(0)).toEqual(['console: Failed to load resource: the server responded with a status of 404 (Not Found)'])

  for (const [width, height] of [
    [1440, 900],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expectNoHorizontalOverflow(page)
    await composerInput(page).blur()
    await page.screenshot({ path: join(sessionScreenshotDir, `sessions-${width}.png`) })
  }

  expect(errors).toEqual([])
})

const sessionRows = (page: Page) => sidebar(page).getByTestId('session-row')
const currentRow = (page: Page) => sidebar(page).locator('[data-testid="session-row"][aria-current="page"]')
const titleInput = (page: Page) => sidebar(page).getByTestId('session-title-input')
const isPatch = (response: { request(): { method(): string } }) => response.request().method() === 'PATCH'

test('the first message titles the session; rename in place with Enter, Escape and blur; duplicates stay plain', async ({ page }) => {
  const errors = trackErrors(page)
  ensureDir(titleScreenshotDir)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await newChat(page)
  const withEmpty = await sessionRows(page).count()
  const id = await newChat(page)
  await expect(sessionRows(page)).toHaveCount(withEmpty)
  await expect(currentRow(page)).toHaveText('New session')
  await expect(currentRow(page)).toHaveAttribute('title', 'New session')
  const empty = await currentRow(page).evaluate((node) => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--bangent-color-ink-3)'
    document.body.append(probe)
    const ink3 = getComputedStyle(probe).color
    probe.remove()
    return { label: getComputedStyle(node.firstElementChild!).color, ink3 }
  })
  expect(empty.label).toBe(empty.ink3)
  await expect(page.locator('main h1')).toHaveText('New session')
  const long = 'please refactor the session store so that titles persist across restarts'
  const auto = 'please refactor the session store so that titles…'
  await send(page, long)
  await expect(currentRow(page)).toHaveText(auto)
  await expect(page.locator('main h1')).toHaveText(auto)
  await expect(currentRow(page)).toHaveAttribute('title', auto)
  await expect(lastAssistantText(page)).toHaveText(`You said: ${long}`)

  const look = (row: Locator) =>
    row.evaluate((node) => {
      const label = getComputedStyle(node.firstElementChild!)
      const style = getComputedStyle(node)
      const probe = document.createElement('span')
      probe.style.color = 'var(--bangent-color-ink)'
      document.body.append(probe)
      const ink = getComputedStyle(probe).color
      probe.remove()
      return {
        width: style.borderLeftWidth,
        color: style.borderLeftColor,
        weight: style.fontWeight,
        background: style.backgroundColor,
        label: { whiteSpace: label.whiteSpace, overflow: label.overflow, textOverflow: label.textOverflow },
        ink,
      }
    })
  const active = await look(currentRow(page))
  expect(active).toMatchObject({ width: '2px', background: 'rgba(0, 0, 0, 0)' })
  expect(active.color).toBe(active.ink)
  expect(active.label).toEqual({ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' })

  await currentRow(page).dblclick()
  await expect(titleInput(page)).toBeFocused()
  await expect(titleInput(page)).toHaveValue(auto)
  expect(await titleInput(page).evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, auto.length])
  expect(await sidebar(page).getByTestId('session-row-editing').evaluate((node) => getComputedStyle(node).borderLeftWidth)).toBe('2px')
  await titleInput(page).fill('Renamed by hand')
  const renamed = page.waitForResponse(isPatch)
  await page.keyboard.press('Enter')
  expect((await renamed).status()).toBe(200)
  await expect(currentRow(page)).toHaveText('Renamed by hand')
  await expect(currentRow(page)).toBeFocused()
  await expect(page.locator('main h1')).toHaveText('Renamed by hand')
  await page.reload({ waitUntil: 'networkidle' })
  expect(await sessionReady(page)).toBe(id)
  await expect(currentRow(page)).toHaveText('Renamed by hand')

  const patches: string[] = []
  page.on('request', (sent) => {
    if (sent.method() === 'PATCH') patches.push(sent.url())
  })
  await currentRow(page).focus()
  await page.keyboard.press('r')
  await expect(titleInput(page)).toBeFocused()
  await titleInput(page).fill('not kept')
  await page.keyboard.press('Escape')
  await expect(titleInput(page)).toHaveCount(0)
  await expect(currentRow(page)).toHaveText('Renamed by hand')
  await page.waitForTimeout(200)
  expect(patches).toEqual([])

  await currentRow(page).dblclick()
  await titleInput(page).fill('Blurred name')
  const blurred = page.waitForResponse(isPatch)
  await page.locator('main h1').click()
  expect((await blurred).status()).toBe(200)
  await expect(currentRow(page)).toHaveText('Blurred name')

  await currentRow(page).dblclick()
  await titleInput(page).fill('')
  const cleared = page.waitForResponse(isPatch)
  await page.keyboard.press('Enter')
  expect((await cleared).status()).toBe(200)
  await expect(currentRow(page)).toHaveText(auto)

  for (let twin = 0; twin < 2; twin += 1) {
    await newChat(page)
    if (twin === 0) await expect(sessionRows(page)).toHaveCount(withEmpty + 1)
    await send(page, `twin ${twin}`)
    await expect(lastAssistantText(page)).toHaveText(`You said: twin ${twin}`)
    await expect(currentRow(page)).toHaveText(`twin ${twin}`)
    await currentRow(page).dblclick()
    await titleInput(page).fill('Twin')
    const saved = page.waitForResponse(isPatch)
    await page.keyboard.press('Enter')
    expect((await saved).status()).toBe(200)
  }
  const twins = sessionRows(page).filter({ hasText: /^Twin$/ })
  await expect(twins).toHaveText(['Twin', 'Twin'])
  await expect(sessionRows(page).filter({ hasText: /·/ })).toHaveCount(0)
  await expect(twins.nth(0)).toHaveAttribute('title', 'Twin')
  await expect(twins.nth(1)).toHaveAttribute('title', 'Twin')
  const other = await look(sidebar(page).locator('[data-testid="session-row"]:not([aria-current])').first())
  expect(other).toMatchObject({ width: '2px', color: 'rgba(0, 0, 0, 0)', weight: active.weight })
  await expect(currentRow(page)).toHaveText('Twin')
  await currentRow(page).dblclick()
  await expect(titleInput(page)).toHaveValue('Twin')
  await page.keyboard.press('Escape')

  const input = await readyComposer(page)
  await input.pressSequentially('@Twi')
  await expect.poll(() => optionTexts(composerOptions(page).filter({ hasText: 'Twin' }))).toEqual(['Session · Twin✓', 'Session · Twin'])
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('@Twin ')
  await input.fill('')

  await sessionRows(page).filter({ hasText: auto }).click()
  await expect(currentRow(page)).toHaveText(auto)
  await expect(lastAssistantText(page)).toHaveText(`You said: ${long}`)
  for (const [width, height] of [
    [1440, 900],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expectNoHorizontalOverflow(page)
    await composerInput(page).blur()
    if (width === 375) {
      await page.getByTestId('sessions-trigger').click()
      await expect(page.getByTestId('sessions-sheet').locator('[data-testid="session-row"][aria-current="page"]')).toHaveText(auto)
    }
    await page.screenshot({ path: join(titleScreenshotDir, `titles-${width}.png`) })
  }
  await page.getByTestId('sessions-close').click()

  expect(errors).toEqual([])
})

test('/theme still renders', async ({ page }) => {
  const errors = trackErrors(page)
  const home = await page.goto('/', { waitUntil: 'networkidle' })
  expect(home?.status()).toBe(200)
  await sessionReady(page)
  for (const [width, height] of [
    [1440, 900],
    [768, 1024],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expectNoHorizontalOverflow(page)
  }
  const response = await page.goto('/theme', { waitUntil: 'networkidle' })
  expect(response?.status()).toBe(200)
  await expect(page.getByTestId('theme-page')).toBeVisible()
  await expect(page.getByTestId('theme-light')).toBeVisible()
  await expect(page.getByTestId('theme-dark')).toBeVisible()
  expect(errors).toEqual([])
})

test('icon actions have names, visible focus and input-appropriate targets; search, rename and collapse work', async ({ page, context }) => {
  const errors = trackErrors(page)
  ensureDir(iconScreenshotDir)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const id = await newChat(page)
  await send(page, 'diff: update the editor route')
  await expect(lastAssistantText(page)).toHaveText('Updated the editor route.')
  await page.getByTestId('tool-summary').click()
  await page.getByTestId('tool-step-trigger').click()
  const copy = page.getByTestId('tool-copy')
  await expect(copy).toBeVisible()
  await copy.click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('diff --git a/apps/web/src/routes/index.tsx')

  const iconButtons = page.locator('button[data-icon-only]:visible')
  const count = await iconButtons.count()
  expect(count).toBeGreaterThanOrEqual(6)
  for (let index = 0; index < count; index += 1) {
    const button = iconButtons.nth(index)
    const label = await button.getAttribute('aria-label')
    expect(label?.trim(), `icon button ${index} needs a label`).toBeTruthy()
    const box = (await button.boundingBox())!
    expect(box.width, `${label} width`).toBeGreaterThanOrEqual(28)
    expect(box.height, `${label} height`).toBeGreaterThanOrEqual(28)
    await page.keyboard.press('Shift')
    await button.focus()
    await expectFocusRing(button)
  }

  await expect(page.locator('main h1')).not.toHaveText('Untitled')
  const title = (await page.locator('main h1').textContent()) ?? ''
  await page.getByTestId('rename-session').click()
  await expect(titleInput(page)).toBeFocused()
  await expect(titleInput(page)).toHaveValue(title)
  await page.keyboard.press('Escape')
  await expect(titleInput(page)).toHaveCount(0)

  await page.getByRole('button', { name: 'Search sessions' }).click()
  const search = page.getByTestId('session-search')
  await expect(search).toBeFocused()
  await search.fill('no session has this title')
  await expect(sessionRows(page)).toHaveCount(0)
  await search.fill(title)
  await expect(currentRow(page)).toContainText(title)
  await page.getByRole('button', { name: 'Search sessions' }).click()
  await expect(search).toHaveCount(0)

  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(page.locator('aside')).toHaveCount(0)
  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  await expect(sidebar(page)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/s/${id}$`))

  await expect(page.getByTestId('more-actions')).toHaveCount(0)
  for (const testId of ['rename-session', 'delete-session', 'theme-toggle', 'open-settings']) await expect(page.getByTestId(testId)).toBeVisible()

  await page.getByTestId('tool-summary').evaluate((node) => node.scrollIntoView({ block: 'nearest' }))
  await page.screenshot({ path: join(iconScreenshotDir, 'icons-1440.png') })
  await page.setViewportSize({ width: 375, height: 812 })
  await expectNoHorizontalOverflow(page)

  const more = page.getByTestId('more-actions')
  await expect(more).toBeVisible()
  for (const testId of ['rename-session', 'delete-session', 'theme-toggle', 'open-settings']) await expect(page.getByTestId(testId)).toHaveCount(0)
  await expect(more).toHaveAttribute('aria-label', 'More actions')
  await expect(more).toHaveAttribute('aria-haspopup', 'menu')
  const moreBox = (await more.boundingBox())!
  expect(moreBox.width).toBeGreaterThanOrEqual(44)
  expect(moreBox.height).toBeGreaterThanOrEqual(44)
  const sendBox = (await page.getByTestId('send-button').boundingBox())!
  expect(Math.min(sendBox.width, sendBox.height)).toBeGreaterThanOrEqual(44)
  const sessions = page.getByRole('button', { name: 'Open sessions' })
  await expect(sessions).toHaveText('')
  const sessionsBox = (await sessions.boundingBox())!
  const titleBox = (await page.locator('main h1').boundingBox())!
  expect(Math.min(sessionsBox.width, sessionsBox.height)).toBeGreaterThanOrEqual(44)
  expect(sessionsBox.x + sessionsBox.width).toBeLessThanOrEqual(titleBox.x)
  expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(moreBox.x)
  await more.focus()
  await page.keyboard.press('Enter')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveText(['Rename session', 'Delete session', /^Switch to (dark|light) theme$/, 'Settings', 'Sign out'])
  const menuBox = (await menu.boundingBox())!
  expect(menuBox.x).toBeGreaterThanOrEqual(0)
  expect(menuBox.y).toBeGreaterThanOrEqual(0)
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(375)
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(812)
  await page.screenshot({ path: join(iconScreenshotDir, 'overflow-375.png') })
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(more).toBeFocused()
  for (const theme of ['dark', 'light'] as const) {
    await more.click()
    await page.getByRole('menuitem', { name: `Switch to ${theme} theme` }).click()
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme ?? 'light')).toBe(theme)
  }
  await more.click()
  await page.getByRole('menuitem', { name: 'Rename session' }).click()
  await expect(page.getByTestId('sessions-sheet').getByTestId('session-title-input')).toBeFocused()
  await page.keyboard.press('Escape')
  await page.getByTestId('sessions-close').click()
  await page.screenshot({ path: join(iconScreenshotDir, 'icons-375.png') })

  expect((await page.goto('/', { waitUntil: 'networkidle' }))?.status()).toBe(200)
  await sessionReady(page)
  expect((await page.goto('/theme', { waitUntil: 'networkidle' }))?.status()).toBe(200)
  for (const theme of ['light', 'dark'] as const) {
    const section = page.getByTestId(`theme-${theme}-icons`)
    await expect(section).toBeVisible()
    expect(await section.evaluate((node) => node.closest('[data-theme]')?.getAttribute('data-theme'))).toBe(theme)
    expect(await section.locator('svg').count()).toBeGreaterThanOrEqual(iconNames.length * 2)
    for (const name of iconNames) await expect(section.locator(`[data-icon="${name}"] svg`)).toHaveCount(2)
  }

  expect(errors).toEqual([])
})

test('a phone can find and reopen a session; closing the sheet clears only its search', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const id = await newChat(page)
  const title = 'Review 编辑器 routes'
  const save = Promise.withResolvers<void>()
  await page.route(`**/api/sessions/${id}`, async (route) => {
    if (route.request().method() === 'PUT' && route.request().postDataJSON().messages.length > 0) await save.promise
    await route.continue()
  })
  try {
    await send(page, title)
    await expect(lastAssistantText(page)).toHaveText(`You said: ${title}`)
    await page.getByTestId('new-chat').click()
    await expect(page).not.toHaveURL(new RegExp(`/s/${id}$`))
  } finally {
    save.resolve()
  }
  await sessionReady(page)

  await page.setViewportSize({ width: 390, height: 844 })
  const trigger = page.getByRole('button', { name: 'Open sessions' })
  const sheet = page.getByRole('dialog', { name: 'Sessions' })
  const search = sheet.getByRole('textbox', { name: 'Search sessions' })
  await trigger.click()
  await expect(sheet).toBeVisible()
  expect((await sheet.boundingBox())!.x).toBe(0)
  await search.fill('nothing by this name')
  await expect(sheet.getByRole('status')).toHaveText('No matching sessions')
  await expect(sheet.getByTestId('session-row')).toHaveCount(0)
  await search.fill('REVIEW 编辑器')
  await sheet.getByRole('button', { name: title, exact: true }).click()
  await expect(sheet).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/s/${id}$`))
  await expect(lastAssistantText(page)).toHaveText(`You said: ${title}`)
  await trigger.click()
  await expect(search).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})

test('a phone reads structured replies without loading embedded media; prompts stay literal', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const id = await newChat(page)
  await page.setViewportSize({ width: 320, height: 568 })
  const media: string[] = []
  await page.route('**/review-image.png', async (route) => {
    media.push(route.request().url())
    await route.abort()
  })
  const code = 'const names = ' + 'files.'.repeat(32) + 'keys()'
  const raw = [
    '检查一下。', '## Files', '- 保留 `index.ts`\n- Keep notes', `\`\`\`ts\n${code}\n\`\`\``,
    '<kbd>Esc</kbd>', '![diagram](/review-image.png)', '[Manual](https://example.test/manual)',
  ].join('\n\n')
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith(`/api/sessions/${id}`)
    && r.request().postDataJSON().messages.some((m: { role: string }) => m.role === 'assistant'))
  await send(page, raw)
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  expect((await saved).ok()).toBe(true)
  for (const reload of [false, true]) {
    if (reload) await page.reload()
    const reply = lastAssistantText(page)
    await expect(reply.getByRole('heading', { name: 'Files' })).toBeVisible()
    await expect(reply.getByRole('listitem')).toHaveCount(2)
    await expect(reply.locator('pre code')).toHaveText(code)
    await expect(reply.locator('pre code')).toHaveCSS('font-family', /^"Geist Mono",/)
    await expect(reply.getByText('<kbd>Esc</kbd>', { exact: true })).toBeVisible()
    await expect(reply.getByRole('link', { name: 'Manual' })).toHaveAttribute('href', 'https://example.test/manual')
    await expect(reply.locator('kbd, img')).toHaveCount(0)
    await expect(reply.getByText('diagram', { exact: true })).toBeVisible()
    await expect(page.getByTestId('user-message')).toHaveText(raw)
    await expectNoHorizontalOverflow(page)
    const pre = reply.locator('pre')
    expect(await pre.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
    await expect(page.getByRole('form', { name: 'Compose message' }).getByRole('button', { name: 'Attach files' })).toBeInViewport()
  }
  expect(media).toEqual([])
})

test('a long change list leaves conflict decisions and the composer in reach on a phone', async ({ page }) => {
  const changes = Array.from({ length: 60 }, (_, i) => ({ path: `src/编辑器/revision-${i}.ts`, kind: 'modified', dir: false, conflict: i === 0 }))
  await page.route('**/api/sessions/*/changes', (route) => route.fulfill({ json: { changes } }))
  await page.setViewportSize({ width: 375, height: 667 })
  await open(page)
  await page.getByTestId('changes-toggle').click()
  const rows = page.getByTestId('change-row')
  await expect(rows.first()).toContainText('(conflict)')
  await rows.last().scrollIntoViewIfNeeded()
  await expect(rows.last()).toBeInViewport()
  for (const id of ['keep-mine', 'keep-main', 'composer-input', 'send-button']) {
    await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 })
  }
  await expectNoHorizontalOverflow(page)
})
