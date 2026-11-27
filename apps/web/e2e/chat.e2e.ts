import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const screenshotDir = process.env.CHAT_UI_SCREENSHOT_DIR ?? join(process.cwd(), 'docs/spikes/artifacts/chat-ui')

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

async function expectFocusRing(page: Page, testId: string) {
  const node = page.getByTestId(testId)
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
  const tool = page.getByTestId('tool-block')
  await expect(tool).toBeVisible()
  await expect(tool).toContainText('apps/web/src/routes/index.tsx')
  await expect(tool).toContainText('+18')
  await expect(tool).toContainText('−4')
  await expect(page.getByTestId('diff-open')).toBeVisible()
  await expect(previewLines(page)).toHaveCount(30)
  await expect(page.getByTestId('tool-panel')).not.toContainText('const added18 = 18')

  const trigger = page.getByTestId('tool-trigger')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('tool-panel')).toBeHidden()
  await expectFocusRing(page, 'tool-trigger')
  await page.keyboard.press('Space')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('tool-panel')).toBeVisible()
  await expect(previewLines(page)).toHaveCount(30)
  await expectFocusRing(page, 'tool-trigger')

  await page.getByTestId('diff-open').click()
  const panel = page.getByTestId('diff-panel')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('diff --git a/apps/web/src/routes/index.tsx')
  await expect(panel).toContainText('const added18 = 18')
  await expect(panelLines(page)).toHaveCount(40)
  await page.getByTestId('diff-close').click()
  await expect(panel).toBeHidden()

  await expect(lastAssistantText(page)).toHaveText('Updated the editor route.')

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
  try {
    mkdirSync(screenshotDir, { recursive: true })
  } catch (error) {
    throw new Error(`Cannot create screenshot directory ${screenshotDir}; set CHAT_UI_SCREENSHOT_DIR to a writable path.`, {
      cause: error,
    })
  }

  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await page.getByTestId('new-chat').click()
  await send(page, 'diff: update the editor route')
  await expect(lastAssistantText(page)).toHaveText('Updated the editor route.')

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
      await expect(previewLines(page)).toHaveCount(8)
      await expect(page.getByTestId('diff-open')).toBeVisible()
      await page.getByTestId('diff-open').click()
      await expect(page.getByTestId('diff-panel')).toBeVisible()
      await expect(panelLines(page)).toHaveCount(40)
      await expectNoHorizontalOverflow(page)
      await page.getByTestId('diff-close').click()
      await expect(page.getByTestId('diff-panel')).toBeHidden()

      const trigger = page.getByTestId('tool-trigger')
      await trigger.click()
      await expect(trigger).toHaveAttribute('aria-expanded', 'false')
      await expect(page.getByTestId('tool-panel')).toBeHidden()
      await trigger.click()
      await expect(trigger).toHaveAttribute('aria-expanded', 'true')
      await expect(previewLines(page)).toHaveCount(8)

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
    await page.getByTestId('tool-trigger').evaluate((node) => node.scrollIntoView({ block: 'nearest' }))
    await page.screenshot({ path: join(screenshotDir, `chat-ui-${width}.png`) })
  }

  expect(errors).toEqual([])
})

test('/theme still renders', async ({ page }) => {
  const errors = trackErrors(page)
  const response = await page.goto('/theme', { waitUntil: 'networkidle' })
  expect(response?.ok()).toBe(true)
  await expect(page.getByTestId('theme-page')).toBeVisible()
  await expect(page.getByTestId('theme-light')).toBeVisible()
  await expect(page.getByTestId('theme-dark')).toBeVisible()
  expect(errors).toEqual([])
})
