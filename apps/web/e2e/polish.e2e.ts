import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { e2eWorkspace, ownerState } from './owner'

/** The pill slides in; its box is measured where it comes to rest, not mid-slide. */
const settledBox = (target: Locator) => target.evaluate((node) => Promise.all(node.getAnimations({ subtree: true })
  .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
  .map((animation) => animation.finished)))

function trackErrors(page: Page): Array<string> {
  const errors: Array<string> = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') {errors.push(`console: ${message.text()}`)}
  })
  return errors
}

async function sendPrompt(page: Page, text: string) {
  const input = page.getByTestId('composer-input')
  const button = page.getByTestId('send-button')
  await expect(async () => {
    await input.fill(text)
    await expect(button).toBeEnabled({ timeout: 500 })
  }).toPass()
  await page.keyboard.press('Escape')
  await button.click()
  await expect(input).toHaveValue('')
}

test.describe('i18n SSR hydration and zero-flash locale', () => {
  test('Accept-Language zh-CN renders Chinese on SSR first frame with zero hydration errors', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      baseURL,
      locale: 'zh-CN',
      storageState: ownerState,
    })
    try {
      const ssrHtml = await (await context.request.get('/settings', { headers: { 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' } })).text()
      expect(ssrHtml).toContain('<html lang="zh-CN"')
      expect(ssrHtml).toContain('>设置<')

      const page = await context.newPage()
      const errors = trackErrors(page)
      for (const route of ['/', '/settings', '/usage', '/theme']) {
        await page.goto(route, { waitUntil: 'load' })
        await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
      }
      await page.goto('/settings', { waitUntil: 'load' })
      await expect(page.getByRole('heading', { level: 1, name: '设置' })).toBeVisible()
      await page.goto('/usage', { waitUntil: 'load' })
      await expect(page.getByRole('heading', { level: 1, name: '用量' })).toBeVisible()
      expect(errors).toEqual([])
    } finally {
      await context.close()
    }
  })

  test('switching language syncs bangent_locale cookie, preserves zero-flash SSR reloads, and clears on system', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      baseURL,
      locale: 'en-US',
      storageState: ownerState,
    })
    try {
      const page = await context.newPage()
      const errors = trackErrors(page)

      await page.goto('/settings', { waitUntil: 'load' })
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()

      await page.getByTestId('settings-language').getByText('中文').click()
      await expect(page.getByRole('heading', { level: 1, name: '设置' })).toBeVisible()

      const zhCookies = await context.cookies()
      expect(zhCookies.find((cookie) => cookie.name === 'bangent_locale')?.value).toBe('zh')
      expect(await page.evaluate(() => localStorage.getItem('bangent.locale'))).toBe('zh')

      // SSR first byte already returns Chinese without waiting for client JS.
      const ssrZh = await (await context.request.get('/settings')).text()
      expect(ssrZh).toContain('<html lang="zh-CN"')
      expect(ssrZh).toContain('>设置<')

      for (const route of ['/', '/settings', '/usage', '/theme']) {
        await page.goto(route, { waitUntil: 'load' })
        await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
      }

      // Legacy localStorage-only user (cookie removed) still hydrates cleanly with zero #418 and migrates the cookie.
      await context.clearCookies({ name: 'bangent_locale' })
      for (const route of ['/', '/settings', '/usage', '/theme']) {
        await page.goto(route, { waitUntil: 'load' })
      }
      await page.goto('/settings', { waitUntil: 'load' })
      await expect(page.getByRole('heading', { level: 1, name: '设置' })).toBeVisible()
      await expect.poll(async () => (await context.cookies()).find((cookie) => cookie.name === 'bangent_locale')?.value).toBe('zh')

      // Switching to English updates cookie; switching back to System clears cookie.
      await page.getByTestId('settings-language').getByText('English').click()
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
      expect((await context.cookies()).find((cookie) => cookie.name === 'bangent_locale')?.value).toBe('en')

      const ssrEn = await (await context.request.get('/settings')).text()
      expect(ssrEn).toContain('<html lang="en"')
      expect(ssrEn).toContain('>Settings<')

      await page.getByTestId('settings-language').getByText('System').click()
      expect((await context.cookies()).find((cookie) => cookie.name === 'bangent_locale')).toBeUndefined()
      expect(errors).toEqual([])
    } finally {
      await context.close()
    }
  })
})

test.describe('touch targets, deduplication, and narrow-screen layout', () => {
  test('coarse-pointer touch targets reach 44px across 390/768/1440 with deduplicated headers and labels', async ({ browser, baseURL }) => {
    const longPath = 'packages/very-long-nested-directory-name-for-polish-e2e/subpath/long-filename-check-component.ts'
    const fullPath = join(e2eWorkspace, 'app', longPath)
    mkdirSync(join(fullPath, '..'), { recursive: true })
    writeFileSync(fullPath, 'export const polishAudit = true\n')

    // Populate a session with a long file path + Chinese period and a failing bash tool trace.
    const deskContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 900 },
      storageState: ownerState,
    })
    let sessionPath: string
    try {
      const page = await deskContext.newPage()
      const errors = trackErrors(page)
      await page.goto('/?project=app', { waitUntil: 'load' })
      await expect(page.getByTestId('project-picker')).toHaveText('app')
      await sendPrompt(page, `[[echo]] 这里是一段中英文混排的回复，引用长路径 \`${longPath}\`。`)
      await expect(page).toHaveURL(/\/s\/[0-9a-f-]{36}$/)
      await expect(page.getByTestId('assistant-message')).toHaveCount(1)
      await expect(page.getByTestId('stop-button')).toHaveCount(0)
      sessionPath = new URL(page.url()).pathname

      // W-05 (1440px): long inline FileLink fragments across lines and keeps trailing Chinese period on the last line, and activates via keyboard.
      const deskFileButton = page.getByTestId('assistant-text').first().getByRole('button', { name: longPath })
      await expect(deskFileButton).toBeVisible()
      const deskPunctuation = await deskFileButton.evaluate((button) => {
        const code = button.closest('code') ?? button
        const next = code.nextSibling
        if (!next || next.nodeType !== Node.TEXT_NODE) {return null}
        const range = document.createRange()
        range.setStart(next, 0)
        range.setEnd(next, 1)
        const punctRect = range.getBoundingClientRect()
        const linkRects = Array.from(button.getClientRects())
        const lastLinkRect = linkRects.at(-1)
        if (!lastLinkRect) {return null}
        return {
          fragmentCount: linkRects.length,
          punctLeft: punctRect.left,
          punctMidY: punctRect.top + punctRect.height / 2,
          lastLinkRight: lastLinkRect.right,
          lastLinkMidY: lastLinkRect.top + lastLinkRect.height / 2,
        }
      })
      expect(deskPunctuation).not.toBeNull()
      expect(deskPunctuation!.fragmentCount).toBeGreaterThan(1)
      expect(deskPunctuation!.punctLeft).toBeGreaterThanOrEqual(deskPunctuation!.lastLinkRight - 2)
      expect(Math.abs(deskPunctuation!.punctMidY - deskPunctuation!.lastLinkMidY)).toBeLessThan(12)

      await deskFileButton.focus()
      await page.keyboard.press('Enter')
      await expect(page.locator('section[aria-label="Files"] h2', { hasText: longPath })).toBeVisible()
      await page.locator('section[aria-label="Files"]').getByRole('button', { name: 'Close files' }).click()

      await sendPrompt(page, '[[bash: ls /nonexistent-polish-regression-path-xyz]]')
      await expect(page.getByTestId('assistant-message')).toHaveCount(2)
      await expect(page.getByTestId('stop-button')).toHaveCount(0)

      // Desktop Files sidebar still renders its Files heading.
      await page.getByRole('button', { name: 'Open files' }).click()
      await expect(page.locator('section[aria-label="Files"] h2', { hasText: 'Files' })).toBeVisible()

      // Desktop /settings has only one visible "Default model" text while keeping the accessible combobox name.
      await page.goto('/settings', { waitUntil: 'load' })
      await page.getByTestId('settings-nav-models').click()
      await expect(page.getByRole('combobox', { name: 'Default model' })).toBeVisible()
      const visibleDefaultModelCount = await page.evaluate(() => {
        let count = 0
        for (const el of document.querySelectorAll('h2, label')) {
          if (el.textContent?.trim() !== 'Default model') {continue}
          const rect = el.getBoundingClientRect()
          if (rect.width > 4 && rect.height > 4) {count++}
        }
        return count
      })
      expect(visibleDefaultModelCount).toBe(1)

      // Desktop /usage fits all 53 weeks without scroll fades.
      await page.goto('/usage', { waitUntil: 'load' })
      await expect(page.getByTestId('usage-heatmap').getByRole('button').first()).toBeAttached()
      await expect(page.getByTestId('usage-heatmap-fade-start')).toHaveCount(0)
      await expect(page.getByTestId('usage-heatmap-fade-end')).toHaveCount(0)
      expect(errors).toEqual([])
    } finally {
      await deskContext.close()
    }

    // Check 390px phone and 768px tablet coarse-pointer targets and layout regressions.
    for (const [width, height, isMobile] of [[390, 844, true], [768, 1024, false]] as const) {
      const context = await browser.newContext({
        baseURL,
        viewport: { width, height },
        hasTouch: true,
        isMobile,
        storageState: ownerState,
      })
      try {
        const page = await context.newPage()
        const errors = trackErrors(page)

        // W-01 empty-state project picker >= 44px.
        await page.goto('/', { waitUntil: 'load' })
        await expect(page.getByTestId('empty-state')).toBeVisible()
        const projectPickerHeight = await page.getByTestId('project-picker').evaluate((el) => el.getBoundingClientRect().height)
        expect(projectPickerHeight).toBeGreaterThanOrEqual(43.5)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)

        // W-01: the index, account and extension controls keep touch targets at every depth.
        await page.goto('/settings', { waitUntil: 'load' })
        const backRect = await page.getByRole('link', { name: 'Back to chat' }).evaluate((el) => el.getBoundingClientRect())
        await page.getByTestId('settings-nav-general').tap()
        const signOutRect = await page.getByTestId('sign-out').evaluate((el) => el.getBoundingClientRect())
        await page.getByRole('button', { name: 'Settings', exact: true }).tap()
        await page.getByTestId('settings-nav-extensions').tap()
        const npmRect = await page.getByLabel('npm package').evaluate((el) => el.getBoundingClientRect())
        expect(backRect.height).toBeGreaterThanOrEqual(43.5)
        expect(signOutRect.height).toBeGreaterThanOrEqual(43.5)
        expect(npmRect.height).toBeGreaterThanOrEqual(43.5)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)

        // W-01 + W-04: only the heatmap scrolls horizontally on either touch viewport.
        const expectUsageWidth = async (stage: string) => {
          const metrics = await page.evaluate(() => {
            const viewportWidth = window.innerWidth
            const { clientWidth, scrollWidth, clientHeight, scrollHeight } = document.documentElement
            return { viewportWidth, clientWidth, scrollWidth, clientHeight, scrollHeight, scrollbarWidth: viewportWidth - clientWidth }
          })
          writeFileSync(test.info().outputPath(`usage-${width}-${stage}.json`), JSON.stringify(metrics))
          expect(metrics.scrollWidth, `/usage ${stage}: ${JSON.stringify(metrics)}`).toBe(metrics.clientWidth)
        }
        await page.goto('/usage', { waitUntil: 'load' })
        expect(await page.getByRole('link', { name: 'Back to chat' }).evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(43.5)
        await expectUsageWidth('entry')
        const heatmap = page.getByTestId('usage-heatmap')
        const days = heatmap.getByRole('button')
        await expect(days.first()).toBeAttached()
        await expectUsageWidth('loaded')
        expect(await days.evaluateAll((nodes) => nodes.every((node) => {
          const box = node.getBoundingClientRect()
          return box.width >= 44 && box.height >= 44
        }))).toBe(true)
        expect(await heatmap.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
        await expect(days.last()).toBeInViewport({ ratio: 1 })
        await expect(page.getByTestId('usage-heatmap-fade-start')).toBeVisible()
        await expect(page.getByTestId('usage-heatmap-fade-end')).toHaveCount(0)
        await heatmap.evaluate((el) => { el.scrollLeft = 0 })
        await expect(days.first()).toBeInViewport({ ratio: 1 })
        await expect(page.getByTestId('usage-heatmap-fade-start')).toHaveCount(0)
        await expect(page.getByTestId('usage-heatmap-fade-end')).toBeVisible()
        await expectUsageWidth('oldest')

        // W-01 /theme Back to chat >= 44px.
        await page.goto('/theme', { waitUntil: 'load' })
        expect(await page.getByRole('link', { name: 'Back to chat' }).evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(43.5)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)

        // W-02, W-05, W-06 on populated session at 390px.
        if (width === 390) {
          await page.goto(sessionPath, { waitUntil: 'load' })
          await expect(page.getByTestId('assistant-message')).toHaveCount(2)

          // W-05 (390px): inline FileLink fragments across lines and keeps trailing Chinese period on the same line (not orphaned).
          const fileButton = page.getByTestId('assistant-text').first().getByRole('button', { name: longPath })
          await expect(fileButton).toBeVisible()
          const punctuationMetrics = await fileButton.evaluate((button) => {
            const code = button.closest('code') ?? button
            const next = code.nextSibling
            if (!next || next.nodeType !== Node.TEXT_NODE) {return null}
            const range = document.createRange()
            range.setStart(next, 0)
            range.setEnd(next, 1)
            const punctRect = range.getBoundingClientRect()
            const linkRects = Array.from(button.getClientRects())
            const lastLinkRect = linkRects.at(-1)
            if (!lastLinkRect) {return null}
            return {
              fragmentCount: linkRects.length,
              punctLeft: punctRect.left,
              punctMidY: punctRect.top + punctRect.height / 2,
              lastLinkRight: lastLinkRect.right,
              lastLinkMidY: lastLinkRect.top + lastLinkRect.height / 2,
            }
          })
          expect(punctuationMetrics).not.toBeNull()
          expect(punctuationMetrics!.fragmentCount).toBeGreaterThan(1)
          expect(punctuationMetrics!.punctLeft).toBeGreaterThanOrEqual(punctuationMetrics!.lastLinkRight - 2)
          expect(Math.abs(punctuationMetrics!.punctMidY - punctuationMetrics!.lastLinkMidY)).toBeLessThan(12)

          // W-06: tool-trace summary chevron stays on the same horizontal row, never wrapped below the text.
          const summary = page.getByTestId('tool-summary').last()
          await expect(summary).toBeVisible()
          const chevronLayout = await summary.evaluate((button) => {
            const spans = Array.from(button.querySelectorAll(':scope > span > span'))
            const textSpan = spans[0]
            const chevronSpan = spans.at(-1)
            if (!textSpan || !chevronSpan) {return null}
            const textRect = textSpan.getBoundingClientRect()
            const chevronRect = chevronSpan.getBoundingClientRect()
            return {
              textLeft: textRect.left,
              textBottom: textRect.bottom,
              chevronLeft: chevronRect.left,
              chevronTop: chevronRect.top,
            }
          })
          expect(chevronLayout).not.toBeNull()
          expect(chevronLayout!.chevronLeft).toBeGreaterThan(chevronLayout!.textLeft)
          expect(chevronLayout!.chevronTop).toBeLessThan(chevronLayout!.textBottom)

          // W-02: mobile Files drawer renders only the Dialog title, without a second Files heading inside FilePanel.
          await page.getByRole('button', { name: 'Open files' }).click()
          const dialog = page.getByRole('dialog', { name: 'Files' })
          await expect(dialog).toBeVisible()
          await expect(dialog.locator('section[aria-label="Files"] h2')).toHaveCount(0)
          await page.keyboard.press('Escape')
          expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
        }
        expect(errors).toEqual([])
      } finally {
        await context.close()
      }
    }
  })
})

test('503 pi-unavailable shows restarting notice in status line and clears automatically on recovery', async ({ page }) => {
  const errors = trackErrors(page)
  await page.goto('/', { waitUntil: 'load' })
  await sendPrompt(page, '[[echo]] hello before restart')
  await expect(page).toHaveURL(/\/s\/[0-9a-f-]{36}$/)
  await expect(page.getByTestId('assistant-message')).toHaveCount(1)
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  const sessionUrl = page.url()

  let unavailable = true
  let initialSnapshotServed = false
  await page.route('**/api/sessions/**', async (route) => {
    const url = route.request().url()
    if (unavailable) {
      if (!initialSnapshotServed && !url.includes('/events') && route.request().method() === 'GET') {
        initialSnapshotServed = true
        await route.continue()
        return
      }
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'pi-unavailable', message: 'The agent is unavailable. Try again when it is running.' } }),
      })
      return
    }
    await route.continue()
  })

  await page.goto(sessionUrl, { waitUntil: 'load' })
  await expect(page.getByTestId('assistant-message')).toHaveCount(1)
  await expect(page.getByTestId('agent-restarting')).toBeVisible()
  await expect(page.getByTestId('agent-restarting')).toHaveText('Agent is restarting; will resume automatically')
  await expect(page.getByTestId('chat-status')).toHaveAttribute('role', 'status')

  unavailable = false
  await expect(page.getByTestId('agent-restarting')).toHaveCount(0, { timeout: 10_000 })
  await page.unroute('**/api/sessions/**')

  // Ignore the intentionally mocked 503 console resource log, verify zero pageerrors.
  expect(errors.filter((line) => line.startsWith('pageerror:'))).toEqual([])
})

test('503 pi-unavailable on first-load entry and session list shows restrained Chinese notice and recovers seamlessly', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    storageState: ownerState,
  })
  try {
    const page = await context.newPage()
    const errors = trackErrors(page)

    // Ensure at least one session exists so the rail populates after recovery.
    await page.goto('/', { waitUntil: 'load' })
    await sendPrompt(page, '[[echo]] zh restart check')
    await expect(page).toHaveURL(/\/s\/[0-9a-f-]{36}$/)
    await expect(page.getByTestId('assistant-message')).toHaveCount(1)
    const sessionPath = new URL(page.url()).pathname

    // Case 1: First-load `/` when session list stream & endpoints return 503 pi-unavailable.
    let unavailable = true
    const piUnavailableBody = JSON.stringify({
      error: { code: 'pi-unavailable', message: 'The agent is unavailable. Try again when it is running.' },
    })
    await page.route('**/api/**', async (route) => {
      const { pathname } = new URL(route.request().url())
      if (unavailable && (pathname === '/api/sessions' || pathname.startsWith('/api/sessions/') || pathname === '/api/projects' || pathname === '/api/settings')) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: piUnavailableBody,
        })
        return
      }
      await route.continue()
    })

    await page.goto('/', { waitUntil: 'load' })
    await expect(page.getByTestId('agent-restarting')).toBeVisible()
    await expect(page.getByTestId('agent-restarting')).toHaveText('Agent 正在重启，连接恢复后自动继续')
    await expect(page.getByTestId('chat-status')).toHaveAttribute('role', 'status')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByText('暂无对话')).toHaveCount(0)

    unavailable = false
    await expect(page.getByTestId('agent-restarting')).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByTestId('session-row').first()).toBeVisible({ timeout: 10_000 })

    // Case 2: First-load `/s/:id` directly while initial snapshot returns 503 pi-unavailable.
    unavailable = true
    await page.goto(sessionPath, { waitUntil: 'load' })
    await expect(page.getByTestId('agent-restarting')).toBeVisible()
    await expect(page.getByTestId('agent-restarting')).toHaveText('Agent 正在重启，连接恢复后自动继续')
    await expect(page.getByRole('alert')).toHaveCount(0)

    unavailable = false
    await expect(page.getByTestId('agent-restarting')).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByTestId('assistant-message')).toHaveCount(1, { timeout: 10_000 })

    await page.unroute('**/api/**')
    expect(errors.filter((line) => line.startsWith('pageerror:'))).toEqual([])
  } finally {
    await context.close()
  }
})

test('session time hydrates cleanly across timezones and refreshes immediately on visibility return', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    locale: 'en-US',
    timezoneId: 'America/Los_Angeles',
    viewport: { width: 1440, height: 900 },
    storageState: ownerState,
  })
  try {
    const page = await context.newPage()
    const errors = trackErrors(page)
    const consoleWarnings: Array<string> = []
    page.on('console', (message) => {
      if (message.type() === 'warning') {consoleWarnings.push(message.text())}
    })

    await page.goto('/', { waitUntil: 'load' })
    await sendPrompt(page, '[[echo]] timezone clock check')
    await expect(page).toHaveURL(/\/s\/[0-9a-f-]{36}$/)
    await expect(page.getByTestId('assistant-message')).toHaveCount(1)

    await page.reload({ waitUntil: 'load' })
    const activeTime = page.locator('[data-testid="session-row"][aria-current="page"]').getByTestId('session-time')
    await expect(activeTime).toBeVisible()
    await expect(activeTime).toHaveText('now')
    await expect(activeTime).toHaveAttribute('title', /\d/)

    // Advance Date.now by 5 minutes and simulate returning to the tab: relative time must refresh immediately without waiting 30s.
    await page.evaluate(() => {
      const offset = 5 * 60_000
      const realNow = Date.now.bind(Date)
      Date.now = () => realNow() + offset
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(activeTime).toHaveText('5m', { timeout: 2000 })

    expect(errors).toEqual([])
    expect(consoleWarnings.filter((line) => /hydration|mismatch|#418/i.test(line))).toEqual([])
  } finally {
    await context.close()
  }
})

function longTurn(tag: string): string {
  return `${tag} ${'the quick brown fox jumps over the lazy dog '.repeat(14)}`
}

function formatSse(events: Array<{ id: number; data: unknown }>): string {
  return events.map(({ id, data }) => `id: ${id}\ndata: ${JSON.stringify(data)}\n\n`).join('')
}

test.describe('reading flow: scroll lock, live jump pill, streaming code fences, and diff folding', () => {
  for (const config of [
    { name: 'desktop light en (1440px)', width: 1440, height: 900, isMobile: false, hasTouch: false, colorScheme: 'light' as const, locale: 'en-US', expectedLive: 'Jump to latest · Generating response', expectedIdle: 'Jump to latest' },
    { name: 'mobile dark zh (390px)', width: 390, height: 844, isMobile: true, hasTouch: true, colorScheme: 'dark' as const, locale: 'zh-CN', expectedLive: '回到底部 · 正在生成回复', expectedIdle: '回到底部' },
  ]) {
    test(`locks scroll during streaming, shows >=44px live pill, and re-pins on click or send — ${config.name}`, async ({ browser, baseURL }) => {
      test.setTimeout(60_000)
      const context = await browser.newContext({
        baseURL,
        viewport: { width: config.width, height: config.height },
        isMobile: config.isMobile,
        hasTouch: config.hasTouch,
        colorScheme: config.colorScheme,
        locale: config.locale,
        storageState: ownerState,
      })
      try {
        const page = await context.newPage()
        const errors = trackErrors(page)

        await page.goto('/', { waitUntil: 'load' })
        await expect(page.locator('html')).toHaveCSS('color-scheme', config.colorScheme)

        // Build a long conversation that overflows the viewport cleanly.
        for (const tag of ['alpha', 'beta', 'gamma']) {
          await sendPrompt(page, `[[echo]] ${longTurn(tag)}`)
          await expect(page.getByTestId('assistant-message').last()).toContainText(tag)
        }
        await expect(page.getByTestId('stop-button')).toHaveCount(0)

        const scroll = page.getByTestId('transcript-scroll')
        const overflow = await scroll.evaluate((node) => node.scrollHeight - node.clientHeight)
        expect(overflow).toBeGreaterThan(240)

        // Start a real live stream, scroll up into history, and verify incoming tokens never steal scrollTop.
        await sendPrompt(page, '[[slow]]')
        await expect(page.getByTestId('stop-button')).toBeVisible()
        await expect(page.getByTestId('assistant-message').last()).toContainText('w2 ')

        const targetTop = Math.max(40, Math.floor(overflow * 0.2))
        await scroll.evaluate((node, top) => {
          node.scrollTop = top
        }, targetTop)

        const jump = page.getByTestId('jump-to-latest')
        await expect(jump).toBeVisible()
        await expect(jump).toHaveAttribute('data-streaming', 'true')
        await expect(jump).toHaveAttribute('aria-label', config.expectedLive)
        await expect(jump.getByTestId('jump-live-indicator')).toBeVisible()

        await settledBox(jump)
        const liveBox = await jump.boundingBox()
        expect(liveBox).not.toBeNull()
        expect(liveBox!.width).toBeGreaterThanOrEqual(44)
        expect(liveBox!.height).toBeGreaterThanOrEqual(44)

        const lockedTop = await scroll.evaluate((node) => node.scrollTop)
        // Wait for multiple additional streaming deltas to land while locked.
        await expect(page.getByTestId('assistant-message').last()).toContainText('w10 ', { timeout: 10_000 })
        const afterStreamTop = await scroll.evaluate((node) => node.scrollTop)
        expect(Math.abs(afterStreamTop - lockedTop)).toBeLessThanOrEqual(2)

        // Click the jump pill: hides immediately and returns to the live bottom.
        await jump.click()
        await expect(jump).toBeHidden()
        await expect.poll(
          () => scroll.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight),
          { timeout: 3000 },
        ).toBeLessThanOrEqual(32)

        // Stop the slow run to keep the test fast, then verify idle pill and send-to-bottom.
        await page.getByTestId('stop-button').click()
        await expect(page.getByTestId('stop-button')).toHaveCount(0)

        await scroll.evaluate((node, top) => {
          node.scrollTop = top
        }, targetTop)
        await expect(jump).toBeVisible()
        await expect(jump).toHaveAttribute('data-streaming', 'false')
        await expect(jump).toHaveAttribute('aria-label', config.expectedIdle)
        await expect(jump.getByTestId('jump-live-indicator')).toHaveCount(0)

        await settledBox(jump)
        const idleBox = await jump.boundingBox()
        expect(idleBox).not.toBeNull()
        expect(idleBox!.width).toBeGreaterThanOrEqual(44)
        expect(idleBox!.height).toBeGreaterThanOrEqual(44)

        // Sending a new prompt while reading history hides the pill and returns smoothly to bottom.
        await sendPrompt(page, '[[echo]] returned to bottom on send')
        await expect(jump).toBeHidden()
        await expect(page.getByTestId('assistant-message').last()).toContainText('returned to bottom on send')
        await expect.poll(
          () => scroll.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight),
          { timeout: 3000 },
        ).toBeLessThanOrEqual(32)

        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
        expect(errors).toEqual([])
      } finally {
        await context.close()
      }
    })
  }

  test('streaming unclosed code fence renders with zero height jump on close, and large diffs fold cleanly across 1440px/390px Light/Dark', async ({ browser, baseURL }) => {
    test.setTimeout(60_000)

    const longToken = 'very_long_unbroken_identifier_segment_'.repeat(6)
    const diffLines = [
      'diff --git a/apps/web/src/chat/reply-text.tsx b/apps/web/src/chat/reply-text.tsx',
      'index 1234567..89abcde 100644',
      '--- a/apps/web/src/chat/reply-text.tsx',
      '+++ b/apps/web/src/chat/reply-text.tsx',
      '@@ -1,24 +1,24 @@',
      ...Array.from({ length: 24 }, (_, i) => (
        i === 2
          ? `+const wideDiffLine_${i} = "${longToken}"`
          : i % 2 === 0
            ? `-const beforeLine_${i} = ${i}`
            : `+const afterLine_${i} = ${i}`
      )),
    ]
    const codeAndDiffPrompt = [
      '[[echo]] Here is a wide code snippet and a large diff:',
      '',
      '```ts',
      `const wideCodeLine = "${longToken}"`,
      'export const ok = true',
      '```',
      '',
      '```diff',
      ...diffLines,
      '```',
    ].join('\n')

    // Step 1: Create a real session containing both the wide code block and the large diff.
    let sessionPath: string
    const seedContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 900 },
      storageState: ownerState,
    })
    try {
      const page = await seedContext.newPage()
      await page.goto('/', { waitUntil: 'load' })
      await sendPrompt(page, codeAndDiffPrompt)
      await expect(page).toHaveURL(/\/s\/[0-9a-f-]{36}$/)
      await expect(page.getByTestId('diff-block')).toBeVisible()
      await expect(page.getByTestId('stop-button')).toHaveCount(0)
      sessionPath = new URL(page.url()).pathname
    } finally {
      await seedContext.close()
    }

    // Step 2: Verify large diff folding, local horizontal scroll, zero page overflow, and >=44px coarse targets across 1440/390 & Light/Dark.
    for (const check of [
      { width: 1440, height: 900, isMobile: false, hasTouch: false, colorScheme: 'light' as const, locale: 'en-US', expectedFoldedLines: 18 },
      { width: 1440, height: 900, isMobile: false, hasTouch: false, colorScheme: 'dark' as const, locale: 'zh-CN', expectedFoldedLines: 18 },
      { width: 390, height: 844, isMobile: true, hasTouch: true, colorScheme: 'light' as const, locale: 'en-US', expectedFoldedLines: 13 },
      { width: 390, height: 844, isMobile: true, hasTouch: true, colorScheme: 'dark' as const, locale: 'zh-CN', expectedFoldedLines: 13 },
    ]) {
      const context = await browser.newContext({
        baseURL,
        viewport: { width: check.width, height: check.height },
        isMobile: check.isMobile,
        hasTouch: check.hasTouch,
        colorScheme: check.colorScheme,
        locale: check.locale,
        storageState: ownerState,
      })
      try {
        const page = await context.newPage()
        const errors = trackErrors(page)
        await page.goto(sessionPath, { waitUntil: 'load' })
        await expect(page.locator('html')).toHaveCSS('color-scheme', check.colorScheme)

        const codeBlock = page.getByTestId('code-block').first()
        const diffBlock = page.getByTestId('diff-block').first()
        await expect(codeBlock).toBeVisible()
        await expect(diffBlock).toBeVisible()

        // Default folded state and exact line count.
        await expect(diffBlock).toHaveAttribute('data-folded', 'true')
        const toggle = diffBlock.getByTestId('diff-fold-toggle')
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        const foldedCount = await diffBlock.getByTestId('diff-block-content').locator('code > span').count()
        expect(foldedCount).toBe(check.expectedFoldedLines)

        // Wide diff and code scroll locally inside <pre>, never overflowing the page.
        const diffScroll = await diffBlock.getByTestId('diff-block-content').evaluate((node) => ({
          scrollWidth: node.scrollWidth,
          clientWidth: node.clientWidth,
        }))
        expect(diffScroll.scrollWidth).toBeGreaterThan(diffScroll.clientWidth)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)

        // Coarse pointer touch targets on code copy & diff fold toggle must be >= 44px.
        if (check.hasTouch) {
          const smallTargets = await page.evaluate(() => {
            const offenders: Array<string> = []
            for (const el of document.querySelectorAll<HTMLElement>('[data-testid="code-copy"], [data-testid="diff-fold-toggle"]')) {
              const rect = el.getBoundingClientRect()
              if (rect.width === 0 || rect.height === 0) {continue}
              if (Math.min(rect.width, rect.height) < 43.5) {
                offenders.push(`${el.dataset.testid}: ${Math.round(rect.width)}x${Math.round(rect.height)}`)
              }
            }
            return offenders
          })
          expect(smallTargets).toEqual([])
        }

        // Expand and collapse with one click, verifying zero horizontal overflow while expanded too.
        await toggle.click()
        await expect(diffBlock).toHaveAttribute('data-folded', 'false')
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        expect(await diffBlock.getByTestId('diff-block-content').locator('code > span').count()).toBe(diffLines.length)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)

        await toggle.click()
        await expect(diffBlock).toHaveAttribute('data-folded', 'true')
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        expect(await diffBlock.getByTestId('diff-block-content').locator('code > span').count()).toBe(check.expectedFoldedLines)

        expect(errors).toEqual([])
      } finally {
        await context.close()
      }
    }

    // Step 3: Verify live streaming unclosed code fence -> partial close -> closed with 0px height jump and 0 DOM remount.
    const streamContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light',
      locale: 'en-US',
      storageState: ownerState,
    })
    try {
      const page = await streamContext.newPage()
      const errors = trackErrors(page)
      const streamSessionId = sessionPath.split('/').at(-1)!
      let stage = 0

      const assistantBase = { role: 'assistant', content: [], stopReason: 'pending', timestamp: Date.now() }
      const fullCode = 'const alpha = "streaming_line_one"\nconst beta = "streaming_line_two"'
      const fullMarkdown = `Intro\n\n\`\`\`ts\n${fullCode}\n\`\`\``

      await page.route(`**/api/sessions/${streamSessionId}/events*`, async (route) => {
        stage += 1
        if (stage === 1) {
          await route.fulfill({
            status: 200,
            contentType: 'text/event-stream',
            body: formatSse([
              { id: 1001, data: { type: 'agent_start' } },
              { id: 1002, data: { type: 'message_start', message: assistantBase } },
              { id: 1003, data: { type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } } },
              { id: 1004, data: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: `Intro\n\n\`\`\`ts\n${fullCode}` } } },
            ]),
          })
          return
        }
        if (stage === 2) {
          await route.fulfill({
            status: 200,
            contentType: 'text/event-stream',
            body: formatSse([
              { id: 1005, data: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '\n``' } } },
            ]),
          })
          return
        }
        if (stage === 3) {
          await route.fulfill({
            status: 200,
            contentType: 'text/event-stream',
            body: formatSse([
              { id: 1006, data: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '`' } } },
              { id: 1007, data: { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: fullMarkdown }], stopReason: 'stop', timestamp: Date.now() } } },
              { id: 1008, data: { type: 'agent_settled' } },
            ]),
          })
          return
        }
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': keepalive\n\n' })
      })

      await page.goto(sessionPath, { waitUntil: 'load' })
      const streamedCode = page.getByTestId('code-block').last()
      await expect(streamedCode).toContainText('streaming_line_two', { timeout: 5000 })
      await expect(streamedCode).toHaveAttribute('data-language', 'ts')

      // Mark the live DOM node and capture its height while the fence is still unclosed.
      const heightUnclosed = await streamedCode.evaluate((node) => {
        node.setAttribute('data-stable-node', '1')
        return node.getBoundingClientRect().height
      })

      // Stage 2: partial closing fence (`\n``) arrives -> zero height jump, zero remount, no stray backticks.
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await expect.poll(() => stage, { timeout: 5000 }).toBeGreaterThanOrEqual(2)
      await page.waitForTimeout(100)
      const stage2 = await streamedCode.evaluate((node) => ({
        height: node.getBoundingClientRect().height,
        sameNode: node.getAttribute('data-stable-node'),
        text: node.querySelector('code')?.textContent ?? '',
      }))
      expect(stage2.sameNode).toBe('1')
      expect(Math.abs(stage2.height - heightUnclosed)).toBeLessThanOrEqual(1)
      expect(stage2.text).toBe(fullCode)

      // Stage 3: closing backtick + message_end + agent_end arrives -> still zero height jump and same DOM node.
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await expect.poll(() => stage, { timeout: 5000 }).toBeGreaterThanOrEqual(3)
      await expect(page.getByTestId('stop-button')).toHaveCount(0, { timeout: 5000 })
      const stage3 = await streamedCode.evaluate((node) => ({
        height: node.getBoundingClientRect().height,
        sameNode: node.getAttribute('data-stable-node'),
        text: node.querySelector('code')?.textContent ?? '',
      }))
      expect(stage3.sameNode).toBe('1')
      expect(Math.abs(stage3.height - heightUnclosed)).toBeLessThanOrEqual(1)
      expect(stage3.text).toBe(fullCode)

      await page.unroute(`**/api/sessions/${streamSessionId}/events*`)
      expect(errors).toEqual([])
    } finally {
      await streamContext.close()
    }
  })
})

test.describe('Round 6: diagnostics check and archived session restore workflow', () => {
  test('settings one-click three-service diagnostics on desktop EN light and mobile ZH dark', async ({ browser, baseURL }) => {
    const cases = [
      {
        width: 1440,
        height: 900,
        isMobile: false,
        hasTouch: false,
        locale: 'en-US',
        colorScheme: 'light' as const,
        sandboxMode: 'Local',
        healthyText: 'Healthy',
        readyText: 'Ready',
        rerunText: 'Check again',
      },
      {
        width: 390,
        height: 844,
        isMobile: true,
        hasTouch: true,
        locale: 'zh-CN',
        colorScheme: 'dark' as const,
        sandboxMode: '本地模式',
        healthyText: '正常',
        readyText: '就绪',
        rerunText: '重新体检',
      },
    ]

    for (const c of cases) {
      const context = await browser.newContext({
        baseURL,
        viewport: { width: c.width, height: c.height },
        isMobile: c.isMobile,
        hasTouch: c.hasTouch,
        locale: c.locale,
        colorScheme: c.colorScheme,
        storageState: ownerState,
      })
      try {
        const page = await context.newPage()
        const errors = trackErrors(page)

        await page.goto('/settings', { waitUntil: 'load' })
        await expect(page.getByTestId('settings-page')).toBeVisible()

        await page.getByTestId('settings-nav-diagnostics').click()
        const runButton = page.getByTestId('diagnostics-run')
        await expect(runButton).toBeVisible()
        if (c.hasTouch) {
          const box = await runButton.evaluate((el) => el.getBoundingClientRect())
          expect(box.height).toBeGreaterThanOrEqual(43.5)
        }

        await runButton.click()
        const list = page.getByTestId('diagnostics-list')
        await expect(list).toBeVisible({ timeout: 10_000 })
        await expect(page.getByTestId('diagnostics-checked-at')).toBeVisible()
        await expect(runButton).toHaveText(c.rerunText)

        await expect(page.getByTestId('diagnostics-item-server')).toHaveAttribute('data-status', 'ok')
        await expect(page.getByTestId('diagnostics-status-server')).toContainText(c.healthyText)
        await expect(page.getByTestId('diagnostics-item-agent')).toHaveAttribute('data-status', 'ok')
        await expect(page.getByTestId('diagnostics-status-agent')).toContainText(c.healthyText)
        await expect(page.getByTestId('diagnostics-item-sandbox')).toHaveAttribute('data-status', 'ok')
        await expect(page.getByTestId('diagnostics-detail-sandbox')).toContainText(c.sandboxMode)
        await expect(page.getByTestId('diagnostics-item-model')).toHaveAttribute('data-status', 'ready')
        await expect(page.getByTestId('diagnostics-status-model')).toContainText(c.readyText)
        await expect(page.getByTestId('diagnostics-detail-model')).toContainText('fake/fake-1')

        // Diagnostics must not expose internal URLs, tokens, or filesystem paths.
        const listText = (await list.textContent()) ?? ''
        expect(listText).not.toContain('http://')
        expect(listText).not.toContain('https://')
        expect(listText).not.toContain('Bearer')
        expect(listText).not.toContain('apiKey')
        expect(listText).not.toContain('/tmp/')

        // Other settings controls stay interactive and unblocked.
        if (c.hasTouch) {await page.goBack()}
        await page.getByTestId('settings-nav-general').click()
        await expect(page.getByTestId('settings-theme')).toBeVisible()
        await expect(page.getByTestId('settings-language')).toBeVisible()

        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
        expect(errors).toEqual([])
      } finally {
        await context.close()
      }
    }
  })

  test('archive viewing and one-click restore from rail and active banner on desktop EN light and mobile ZH dark', async ({ browser, baseURL }) => {
    // 1. Desktop 1440px, EN, Light: restore from sidebar archived row AND from active archived banner.
    const deskContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 900 },
      locale: 'en-US',
      colorScheme: 'light',
      storageState: ownerState,
    })
    try {
      const page = await deskContext.newPage()
      const errors = trackErrors(page)

      await page.goto('/', { waitUntil: 'load' })
      const title = 'r6-archive-desktop-en'
      await sendPrompt(page, title)
      await expect(page.getByText(`ack: ${title}`)).toBeVisible({ timeout: 10_000 })
      await expect(page).toHaveURL(/\/s\/[A-Za-z0-9_-]+$/)

      const rail = page.locator('aside')
      const liveRow = rail.getByTestId('session-list').getByTestId('session-row').filter({ hasText: title })
      await expect(liveRow).toBeVisible()

      // Archive via session menu -> banner and archived section appear immediately.
      await page.getByTestId('session-actions').click()
      await page.getByRole('menuitem', { name: 'Archive session' }).click()
      await expect(page.getByTestId('archived-banner')).toBeVisible()
      await expect(page.getByTestId('archived-banner')).toContainText('Archived session')
      await expect(liveRow).toHaveCount(0)

      // Expand archived list and one-click restore directly from the rail row.
      const toggle = rail.getByTestId('archived-toggle')
      await expect(toggle).toBeVisible()
      await toggle.click()
      const archivedItem = rail.getByTestId('archived-session-list').getByTestId('archived-row-item').filter({ hasText: title })
      await expect(archivedItem).toBeVisible()
      await archivedItem.getByTestId('restore-archived-session').click()

      await expect(page.getByTestId('archived-banner')).toHaveCount(0)
      await expect(liveRow).toBeVisible()
      await expect(archivedItem).toHaveCount(0)

      // Archive again, leave session, reopen from archived section, and restore via top banner.
      await page.getByTestId('session-actions').click()
      await page.getByRole('menuitem', { name: 'Archive session' }).click()
      await expect(page.getByTestId('archived-banner')).toBeVisible()
      await rail.getByTestId('new-chat').click()
      await expect(page.getByTestId('empty-state')).toBeVisible()
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
        await toggle.click()
      }
      await rail.getByTestId('archived-session-list').getByTestId('session-row').filter({ hasText: title }).click()
      await expect(page.getByTestId('archived-banner')).toBeVisible()
      await page.getByTestId('restore-active-session').click()
      await expect(page.getByTestId('archived-banner')).toHaveCount(0)
      await expect(liveRow).toBeVisible()

      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
      expect(errors).toEqual([])
    } finally {
      await deskContext.close()
    }

    // 2. Mobile 390px, ZH, Dark, coarse touch: verify >=44px hit targets and one-click restore from sheet.
    const mobileContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: 'zh-CN',
      colorScheme: 'dark',
      storageState: ownerState,
    })
    try {
      const page = await mobileContext.newPage()
      const errors = trackErrors(page)

      await page.goto('/', { waitUntil: 'load' })
      const title = 'r6-archive-mobile-zh'
      await sendPrompt(page, title)
      await expect(page.getByText(`ack: ${title}`)).toBeVisible({ timeout: 10_000 })
      await expect(page).toHaveURL(/\/s\/[A-Za-z0-9_-]+$/)

      await page.getByTestId('session-actions').click()
      await page.getByRole('menuitem', { name: '归档对话' }).click()

      const banner = page.getByTestId('archived-banner')
      await expect(banner).toBeVisible()
      await expect(banner).toContainText('此对话已归档')
      const bannerRestore = page.getByTestId('restore-active-session')
      const bannerRestoreBox = await bannerRestore.evaluate((el) => el.getBoundingClientRect())
      expect(bannerRestoreBox.height).toBeGreaterThanOrEqual(43.5)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)

      // Open mobile sheet, verify >=44px toggle & restore button, restore directly from archived list.
      await page.getByTestId('sessions-trigger').click()
      const sheet = page.getByTestId('sessions-sheet')
      const toggle = sheet.getByTestId('archived-toggle')
      await expect(toggle).toBeVisible()
      await expect(toggle).toContainText('已归档')
      const toggleBox = await toggle.evaluate((el) => el.getBoundingClientRect())
      expect(toggleBox.height).toBeGreaterThanOrEqual(43.5)
      await toggle.click()

      const archivedItem = sheet.getByTestId('archived-session-list').getByTestId('archived-row-item').filter({ hasText: title })
      await expect(archivedItem).toBeVisible()
      const rowRestore = archivedItem.getByTestId('restore-archived-session')
      const rowRestoreBox = await rowRestore.evaluate((el) => el.getBoundingClientRect())
      expect(rowRestoreBox.width).toBeGreaterThanOrEqual(43.5)
      expect(rowRestoreBox.height).toBeGreaterThanOrEqual(43.5)

      await rowRestore.click()
      await expect(sheet.getByTestId('session-list').getByTestId('session-row').filter({ hasText: title })).toBeVisible()
      await expect(archivedItem).toHaveCount(0)

      await page.getByTestId('sessions-close').click()
      await expect(banner).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
      expect(errors).toEqual([])
    } finally {
      await mobileContext.close()
    }
  })
})

test.describe('in-session search and markdown export', () => {
  test('searches across prose/code/folded diff/tool trace, preserves scroll lock, and exports sanitized Markdown on desktop EN light and mobile ZH dark', async ({ browser, baseURL }) => {
    test.setTimeout(90_000)

    const shotDir = process.env.R7_SHOT_DIR
    if (shotDir) {
      mkdirSync(shotDir, { recursive: true })
    }

    const diffLines = [
      'diff --git a/apps/web/src/chat/transcript-search.ts b/apps/web/src/chat/transcript-search.ts',
      'index 1111111..2222222 100644',
      '--- a/apps/web/src/chat/transcript-search.ts',
      '+++ b/apps/web/src/chat/transcript-search.ts',
      '@@ -1,24 +1,24 @@',
      ...Array.from({ length: 24 }, (_, i) => (
        i === 21
          ? '+const hiddenDiffMarker = "AuroraSignal_DiffLine21"'
          : i % 2 === 0
            ? `-const prevLine_${i} = ${i}`
            : `+const nextLine_${i} = ${i}`
      )),
    ]

    const richPrompt = [
      '[[echo]] Summary for AuroraSignal check with test redaction targets:',
      'Header Bearer secret-demo-token-123456 and http://127.0.0.1:3102/internal and /home/owner/private/key.pem',
      '',
      '```ts',
      'export const codeMarker = "AuroraSignal_CodeBlock"',
      '```',
      '',
      '```diff',
      ...diffLines,
      '```',
    ].join('\n')

    const fillerLines = Array.from({ length: 18 }, (_, i) => `Filler line ${i + 1}: steady neutral reading rhythm for scroll lock verification.`).join('\n')

    // 1. Seed a single rich session containing prose, code block, folded large diff, tool trace output, and enough height to scroll.
    let sessionPath: string
    const seedContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 900 },
      storageState: ownerState,
    })
    try {
      const page = await seedContext.newPage()
      await page.goto('/', { waitUntil: 'load' })
      await sendPrompt(page, richPrompt)
      await expect(page).toHaveURL(/\/s\/[0-9a-f-]{36}$/)
      await expect(page.getByTestId('diff-block')).toBeVisible()
      await expect(page.getByTestId('stop-button')).toHaveCount(0)

      await sendPrompt(page, '[[bash: echo AuroraSignal_ToolOutput]]')
      await expect(page.getByTestId('tool-group')).toBeVisible()
      await expect(page.getByTestId('stop-button')).toHaveCount(0)

      await sendPrompt(page, `[[echo]] Tail block 1\n\n${fillerLines}`)
      await expect(page.getByTestId('assistant-message').last()).toContainText('Tail block 1')
      await expect(page.getByTestId('stop-button')).toHaveCount(0)

      await sendPrompt(page, `[[echo]] Tail block 2\n\n${fillerLines}`)
      await expect(page.getByTestId('assistant-message').last()).toContainText('Tail block 2')
      await expect(page.getByTestId('stop-button')).toHaveCount(0)

      sessionPath = new URL(page.url()).pathname
    } finally {
      await seedContext.close()
    }

    // 2. Desktop 1440px, EN, Light: shortcuts (without hijacking Ctrl+F), search navigation, auto-expand diff & tool trace, scroll lock preservation, and Markdown download/copy.
    const deskContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 900 },
      locale: 'en-US',
      colorScheme: 'light',
      acceptDownloads: true,
      storageState: ownerState,
    })
    try {
      const page = await deskContext.newPage()
      const errors = trackErrors(page)
      await page.goto(sessionPath, { waitUntil: 'load' })
      await expect(page.locator('html')).toHaveAttribute('lang', 'en')
      await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
      await expect(page.getByTestId('diff-block')).toHaveAttribute('data-folded', 'true')
      await expect(page.getByTestId('tool-summary')).toHaveAttribute('aria-expanded', 'false')

      // Never hijack native Ctrl+F / Cmd+F.
      const nativeFindPrevented = await page.evaluate(() => {
        const ctrlEvent = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true, bubbles: true })
        window.dispatchEvent(ctrlEvent)
        const metaEvent = new KeyboardEvent('keydown', { key: 'f', metaKey: true, cancelable: true, bubbles: true })
        window.dispatchEvent(metaEvent)
        return ctrlEvent.defaultPrevented || metaEvent.defaultPrevented
      })
      expect(nativeFindPrevented).toBe(false)
      await expect(page.getByTestId('transcript-search-bar')).toHaveCount(0)

      // Open via non-editable `/` shortcut, close via Esc, reopen via Ctrl+Shift+F.
      await page.locator('header h1').click()
      await page.keyboard.press('/')
      const searchBar = page.getByTestId('transcript-search-bar')
      const searchInput = page.getByTestId('transcript-search-input')
      await expect(searchBar).toBeVisible()
      await expect(searchInput).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(searchBar).toHaveCount(0)

      await page.keyboard.press('Control+Shift+f')
      await expect(searchBar).toBeVisible()
      await expect(searchInput).toBeFocused()

      // Search case-insensitively across all loaded content.
      await searchInput.fill('aurorasignal')
      const countBadge = page.getByTestId('transcript-search-count')
      await expect(countBadge).toBeVisible()
      await expect(page.getByTestId('transcript-search-status')).toBeEmpty()
      const initialCountText = (await countBadge.textContent()) ?? ''
      const countMatch = /^0 \/ (\d+)$/.exec(initialCountText.trim())
      expect(countMatch).not.toBeNull()
      const totalMatches = Number(countMatch?.[1] ?? 0)
      expect(totalMatches).toBeGreaterThanOrEqual(6)

      // Only explicit navigation reveals a match. It can open a folded diff without changing the live thread.
      const location = page.getByTestId('history-location')
      await expect(location).toHaveCount(0)
      const locatedDiff = location.getByTestId('diff-block')
      for (let index = 1; index <= totalMatches; index++) {
        await searchInput.press('Enter')
        await expect(countBadge).toHaveText(`${index} / ${totalMatches}`)
        await expect(page.getByTestId('transcript-search-status')).toBeEmpty()
        if (await locatedDiff.getByTestId('search-match').count()) {break}
      }
      await expect(locatedDiff).toHaveAttribute('data-folded', 'false')
      await expect(locatedDiff.getByTestId('search-match')).toBeVisible()
      await expect(locatedDiff.getByTestId('diff-block-content')).toContainText('AuroraSignal_DiffLine21')

      if (shotDir) {
        await page.screenshot({ path: join(shotDir, 'desktop-1440-en-light-search-diff.png') })
      }

      // The historical trace opens only for the selected hit.
      const toolGroup = location.getByTestId('tool-group')
      for (let step = 0; step < totalMatches; step++) {
        await searchInput.press('Enter')
        await expect(page.getByTestId('transcript-search-status')).toBeEmpty()
        if (await toolGroup.getByTestId('search-match').count()) {break}
      }
      await expect(toolGroup.getByTestId('tool-summary')).toHaveAttribute('aria-expanded', 'true')
      await expect(toolGroup.getByTestId('search-match')).toBeVisible()

      const beforeBack = (await countBadge.textContent())?.trim() ?? ''
      await searchInput.press('Shift+Enter')
      await expect(countBadge).not.toHaveText(beforeBack)

      // Zero-match state displays 0 / 0 and disables prev/next.
      await searchInput.fill('nonexistent-signal-zzz-999')
      await expect(countBadge).toHaveText('0 / 0')
      await expect(page.getByTestId('transcript-search-prev')).toBeDisabled()
      await expect(page.getByTestId('transcript-search-next')).toBeDisabled()
      await expect(page.getByTestId('search-match')).toHaveCount(0)

      // History results do not take the live reading lock or move the reading position.
      const thread = page.getByTestId('transcript-scroll')
      await thread.hover()
      await page.mouse.wheel(0, -600)
      const jumpPill = page.getByTestId('jump-to-latest')
      await expect(jumpPill).toBeVisible()
      const readingTop = await thread.evaluate((node) => node.scrollTop)
      await searchInput.fill('aurorasignal')
      await expect(countBadge).toHaveText(`0 / ${totalMatches}`)
      await searchInput.press('Enter')
      await expect(location.getByTestId('search-match')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(searchBar).toHaveCount(0)
      await expect(page.getByTestId('search-match')).toHaveCount(0)
      await expect(jumpPill).toBeVisible()
      expect(Math.abs(await thread.evaluate((node) => node.scrollTop) - readingTop)).toBeLessThan(80)
      await jumpPill.click()
      await expect(jumpPill).toHaveCount(0)

      // Run a live bash tool whose stdout contains a needle not present in the command itself, then verify search auto-expands BOTH tool trace and tool output panel.
      await sendPrompt(page, '[[bash: printf "ToolOut_%s" "OnlyNeedle"]]')
      await expect(page.getByTestId('tool-group')).toHaveCount(2)
      const liveToolGroup = page.getByTestId('tool-group').last()
      await expect(liveToolGroup).toBeVisible()
      await expect(page.getByTestId('stop-button')).toHaveCount(0)
      await expect(liveToolGroup.getByTestId('tool-summary')).toHaveAttribute('aria-expanded', 'false')

      await page.getByTestId('transcript-search-trigger').click()
      await expect(searchBar).toBeVisible()
      await searchInput.fill('ToolOut_OnlyNeedle')
      await expect(countBadge).toHaveText(/^0 \/ [12]$/)
      await searchInput.press('Enter')
      const locatedTool = location.getByTestId('tool-group')
      await expect(locatedTool.getByTestId('tool-summary')).toHaveAttribute('aria-expanded', 'true')
      await expect(locatedTool.getByTestId('tool-step-panel')).toBeVisible()
      await expect(locatedTool.getByTestId('tool-step-panel').getByTestId('search-match')).toHaveText('ToolOut_OnlyNeedle')

      if (shotDir) {
        await page.screenshot({ path: join(shotDir, 'desktop-1440-en-light-search-tool.png') })
      }

      await page.keyboard.press('Escape')
      await expect(searchBar).toHaveCount(0)

      // Markdown download via session actions menu: verify filename and sanitized content (no secrets or internal paths).
      const downloadPromise = page.waitForEvent('download')
      await page.getByTestId('session-actions').click()
      await page.getByRole('menuitem', { name: 'Download Markdown' }).click()
      const download = await downloadPromise
      expect(download.suggestedFilename()).toMatch(/\.md$/)
      expect(download.suggestedFilename()).not.toContain('/')
      const downloadedPath = await download.path()
      expect(downloadedPath).toBeTruthy()
      const exportedMd = readFileSync(downloadedPath, 'utf8')
      expect(exportedMd).toContain('# ')
      expect(exportedMd).toContain('AuroraSignal')
      expect(exportedMd).not.toContain('secret-demo-token-123456')
      expect(exportedMd).not.toContain('127.0.0.1:3102')
      expect(exportedMd).not.toContain('/home/owner/private/key.pem')
      expect(exportedMd).toContain('[redacted]')
      expect(exportedMd).toContain('[redacted-url]')
      expect(exportedMd).toContain('[redacted-path]')

      // Markdown one-click copy via session actions menu: verify feedback and sanitized clipboard text.
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: (text: string) => {
              document.documentElement.dataset.copiedMarkdown = text
              return Promise.resolve()
            },
          },
        })
      })
      await page.getByTestId('session-actions').click()
      await page.getByRole('menuitem', { name: 'Copy Markdown' }).click()
      await expect(page.getByTestId('export-feedback')).toContainText('Copied Markdown')
      const copiedMd = await page.evaluate(() => document.documentElement.dataset.copiedMarkdown ?? '')
      expect(copiedMd).toContain('AuroraSignal')
      expect(copiedMd).not.toContain('secret-demo-token-123456')
      expect(copiedMd).not.toContain('/home/owner/private/key.pem')

      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
      expect(errors).toEqual([])
    } finally {
      await deskContext.close()
    }

    // 3. Mobile 390px, ZH, Dark, coarse touch: >=44px targets on search & export menu, auto-expand, copy feedback, zero horizontal overflow.
    const mobileContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: 'zh-CN',
      colorScheme: 'dark',
      storageState: ownerState,
    })
    try {
      const page = await mobileContext.newPage()
      const errors = trackErrors(page)
      await page.goto(sessionPath, { waitUntil: 'load' })
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
      await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')

      const searchTrigger = page.getByTestId('transcript-search-trigger')
      await expect(searchTrigger).toBeVisible()
      const triggerBox = await searchTrigger.evaluate((el) => el.getBoundingClientRect())
      expect(triggerBox.width).toBeGreaterThanOrEqual(43.5)
      expect(triggerBox.height).toBeGreaterThanOrEqual(43.5)

      await searchTrigger.click()
      const searchBar = page.getByTestId('transcript-search-bar')
      const searchInput = page.getByTestId('transcript-search-input')
      await expect(searchBar).toBeVisible()

      // Verify all search controls meet >=44px touch target requirement on compact/coarse screens.
      for (const testId of ['transcript-search-input', 'transcript-search-prev', 'transcript-search-next', 'transcript-search-close']) {
        const box = await page.getByTestId(testId).evaluate((el) => el.getBoundingClientRect())
        expect(box.height, `${testId} height`).toBeGreaterThanOrEqual(43.5)
        if (testId !== 'transcript-search-input') {
          expect(box.width, `${testId} width`).toBeGreaterThanOrEqual(43.5)
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)

      await searchInput.fill('aurorasignal')
      const countBadge = page.getByTestId('transcript-search-count')
      await expect(countBadge).toBeVisible()
      await expect(page.getByTestId('transcript-search-status')).toBeEmpty()
      const mobileCount = /^0 \/ (\d+)$/.exec(((await countBadge.textContent()) ?? '').trim())
      expect(mobileCount).not.toBeNull()
      const total = Number(mobileCount?.[1] ?? 0)
      expect(total).toBeGreaterThanOrEqual(6)

      // Tap next until the matched historical diff expands on 390px mobile.
      const diffBlock = page.getByTestId('history-location').getByTestId('diff-block')
      for (let index = 1; index <= total; index++) {
        await page.getByTestId('transcript-search-next').click()
        await expect(countBadge).toHaveText(`${index} / ${total}`)
        await expect(page.getByTestId('transcript-search-status')).toBeEmpty()
        if (await diffBlock.getByTestId('search-match').count()) {break}
      }
      await expect(diffBlock).toHaveAttribute('data-folded', 'false')
      await expect(diffBlock.getByTestId('search-match')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)

      if (shotDir) {
        await page.screenshot({ path: join(shotDir, 'mobile-390-zh-dark-search.png') })
      }

      await page.getByTestId('transcript-search-close').click()
      await expect(searchBar).toHaveCount(0)
      await expect(page.getByTestId('search-match')).toHaveCount(0)

      // Open session menu, verify Chinese export items have >=44px touch height, capture screenshot, and verify copy feedback.
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: () => Promise.resolve() },
        })
      })
      await page.getByTestId('session-actions').click()
      const downloadItem = page.getByRole('menuitem', { name: '下载 Markdown' })
      const copyItem = page.getByRole('menuitem', { name: '复制 Markdown' })
      await expect(downloadItem).toBeVisible()
      await expect(copyItem).toBeVisible()
      expect((await downloadItem.evaluate((el) => el.getBoundingClientRect())).height).toBeGreaterThanOrEqual(43.5)
      expect((await copyItem.evaluate((el) => el.getBoundingClientRect())).height).toBeGreaterThanOrEqual(43.5)

      if (shotDir) {
        await page.screenshot({ path: join(shotDir, 'mobile-390-zh-dark-menu.png') })
      }

      await copyItem.click()
      await expect(page.getByTestId('export-feedback')).toContainText('已复制 Markdown')
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
      expect(errors).toEqual([])
    } finally {
      await mobileContext.close()
    }
  })
})
