import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'

const screenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/chat-ui')
const traceScreenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/tool-trace')
const approvalScreenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/approval')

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

async function open(page: Page) {
  await page.goto('/', { waitUntil: 'networkidle' })
  await expect(page.getByTestId('chat-page')).toBeVisible()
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
  await page.getByTestId('new-chat').click()
  await expect(page.getByTestId('empty-state')).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await send(page, 'diff: update the editor route')
  await expect(lastAssistantText(page)).toHaveText('Updated the editor route.')
  const group = page.getByTestId('tool-group')
  const summary = group.getByTestId('tool-summary')
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await expect(summary).toHaveText(/^1 call( · (\d+ms|\d+\.\ds))?$/)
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
  expect(await input.evaluate((node) => getComputedStyle(node).outlineStyle)).not.toBe('none')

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
  await page.getByTestId('new-chat').click()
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
const finishedSummary = /^4 calls · (\d+ms|\d+\.\ds)$/

async function startTrace(page: Page) {
  await page.getByTestId('new-chat').click()
  await expect(page.getByTestId('empty-state')).toBeVisible()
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
  await expect(summary).toHaveText(/^\d+ calls? · (\d+ms|\d+\.\ds) · (bash|read|edit)$/)
  await expect(group.getByTestId('tool-live')).toHaveText(/^Running (bash( bun test| bun run lint)?|read( apps\/web\/src\/chat\/diff-view\.tsx)?|edit( apps\/web\/src\/routes\/index\.tsx)?)$/)
  await waitForSummary(summary, /^4 calls · (\d+ms|\d+\.\ds) · bash$/)

  await expect(lastAssistantText(page)).toHaveText(traceDone)
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await expect(group.getByTestId('tool-panel')).toBeHidden()
  await expect(summary).toHaveText(finishedSummary)
  await expect(group.getByTestId('tool-live')).toHaveText(/^4 calls finished in (\d+ms|\d+\.\ds) with 1 failure$/)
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

  const runningIcon = group.getByRole('img', { name: 'Running' })
  await expect(runningIcon).toBeVisible()
  expect(await runningIcon.evaluate((node) => getComputedStyle(node).animationName)).toBe('none')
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
  await page.getByTestId('new-chat').click()
  const untitled = sidebar(page).getByTestId('session-row').filter({ hasText: 'Untitled' })
  await expect(untitled).toHaveCount(1)
  await expect(untitled).toHaveAttribute('aria-current', 'page')

  await page.getByTestId('delete-session').click()
  const row = activeApprovalRow(page)
  await expect(row.getByTestId('approval-question')).toHaveText('Delete this session?')
  await expect(row.getByTestId('approval-detail')).toHaveText(/^Untitled · session-/)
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
  await expect(page.getByTestId('approval-live')).toHaveText(/^Cancelled: Untitled · session-/)
  await expect(untitled).toHaveCount(1)

  await page.getByTestId('delete-session').click()
  await expect(activeApprovalRow(page).getByTestId('approval-question')).toHaveText('Delete this session?')
  await expect(approve).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(untitled).toHaveCount(0)
  await expect(page.getByTestId('approval-live')).toHaveText(/^Approved: Untitled · session-/)
  await expect(sidebar(page).getByTestId('session-row')).toHaveCount(3)
  await expect(page.getByTestId('approval')).toHaveCount(0)
  await expectNoHorizontalOverflow(page)

  expect(errors).toEqual([])
})

test('a `$ ` command that writes is gated, queued one at a time, and never reaches the model', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await page.getByTestId('new-chat').click()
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

  await page.locator('aside').getByTestId('session-row').filter({ hasText: 'Editor route' }).click()
  await expect(page.getByTestId('approval')).toHaveCount(0)

  expect(errors).toEqual([])
})

test('pausing the sandbox: approval screenshots at 1440 and 375', async ({ page }) => {
  const errors = trackErrors(page)
  ensureDir(approvalScreenshotDir)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await page.getByTestId('new-chat').click()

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

test('/theme still renders', async ({ page }) => {
  const errors = trackErrors(page)
  const home = await page.goto('/', { waitUntil: 'networkidle' })
  expect(home?.status()).toBe(200)
  const response = await page.goto('/theme', { waitUntil: 'networkidle' })
  expect(response?.status()).toBe(200)
  await expect(page.getByTestId('theme-page')).toBeVisible()
  await expect(page.getByTestId('theme-light')).toBeVisible()
  await expect(page.getByTestId('theme-dark')).toBeVisible()
  expect(errors).toEqual([])
})
