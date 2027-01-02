import { expect, test } from '@playwright/test'
import type { UsageReport } from '@bangent/protocol'

test('the rail opens usage: a year of days in one tab stop that arrows move through', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('workspace-actions').click()
  await page.getByRole('menuitem', { name: 'Usage', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\?section=usage$/)
  const heatmap = page.getByRole('group', { name: 'Tokens per day' })
  const today = heatmap.locator('button[tabindex="0"]')
  await expect(today).toHaveCount(1)
  const days = await heatmap.getByRole('button').count()
  expect(days).toBeGreaterThan(52 * 7)
  expect(days).toBeLessThanOrEqual(53 * 7)

  const todayDate = await today.getAttribute('data-date')
  await today.focus()
  await page.keyboard.press('ArrowLeft')
  const weekBefore = new Date(Date.parse(`${todayDate}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10)
  await expect(page.locator(':focus')).toHaveAttribute('data-date', weekBefore)
  await expect(heatmap.locator('button[tabindex="0"]')).toHaveAttribute('data-date', weekBefore)
  await expect(page.getByTestId('usage-day')).toHaveText(await page.locator(':focus').getAttribute('aria-label') ?? '')
})

test.describe('touch usage', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the visible months follow scrolling and each first carries its own month, including New Year', async ({ page }) => {
    const report: UsageReport = {
      timeZone: 'UTC', from: '2025-12-28', to: '2026-12-29',
      total: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, calls: 0 },
      days: [], models: [], projects: [],
    }
    await page.route((url) => url.pathname === '/api/usage', (route) => route.fulfill({ json: report }))
    await page.goto('/usage')
    const heatmap = page.getByTestId('usage-heatmap')
    const range = page.getByTestId('usage-months')
    const day = (date: string) => heatmap.locator(`[data-date="${date}"]`)
    const newest = day(report.to)
    await expect(newest).toBeInViewport({ ratio: 1 })
    await expect(range).toBeVisible()
    await expect(range).toHaveText(/Nov.*Dec.*2026/)
    await expect(day('2026-11-30')).toHaveText('30')
    const first = day('2026-12-01')
    await expect(first.getByText('Dec', { exact: true })).toBeInViewport({ ratio: 1 })
    await first.tap()
    await expect(first).toBeFocused()
    await expect(page.getByTestId('usage-day')).toContainText('Dec 1, 2026')
    await page.keyboard.press('ArrowUp')
    await expect(day('2026-11-30')).toBeFocused()
    await page.keyboard.press('Home')
    await expect(day(report.from)).toBeFocused()
    await expect(range).toHaveText(/Dec 2025.*Feb 2026/)
    await expect(day('2026-01-01').getByText('Jan', { exact: true })).toBeInViewport({ ratio: 1 })
    await heatmap.evaluate(node => { node.scrollLeft = node.scrollWidth * 20 / 53 })
    await expect(range).toHaveText(/May.*Jul.*2026/)
    await expect(day('2026-06-01').getByText('Jun', { exact: true })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('End')
    await expect(newest).toBeFocused()
    await page.setViewportSize({ width: 768, height: 1024 })
    await expect(range).toHaveText(/Sep.*Dec.*2026/)
    await expect(newest).toBeInViewport({ ratio: 1 })
    for (const [date, month] of [['2026-10-01', 'Oct'], ['2026-11-01', 'Nov'], ['2026-12-01', 'Dec']]) {
      const cell = day(date)
      await expect(cell.getByText(month, { exact: true })).toBeInViewport({ ratio: 1 })
      expect(await cell.evaluate(node => node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth)).toBe(true)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(range).toHaveText(/Nov.*Dec.*2026/)
    await expect(newest).toBeInViewport({ ratio: 1 })
    await expect(heatmap.locator('button[tabindex="0"]')).toHaveCount(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  })

  test('adjacent days have separate full targets and a tap selects the keyboard starting date', async ({ page }) => {
    await page.goto('/usage')
    const heatmap = page.getByTestId('usage-heatmap')
    const days = heatmap.getByRole('button')
    await expect(days.last()).toBeInViewport({ ratio: 1 })
    const targets = await days.evaluateAll(nodes => {
      const boxes = nodes.map(node => node.getBoundingClientRect())
      return boxes.every((box, i) => box.width >= 44 && box.height >= 44 &&
        (!boxes[i + 1] || box.right <= boxes[i + 1].left || box.bottom <= boxes[i + 1].top) &&
        (!boxes[i + 7] || box.right <= boxes[i + 7].left))
    })
    expect(targets).toBe(true)
    const previousWeek = days.nth(-8)
    await expect(previousWeek).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
    await previousWeek.tap()
    await expect(previousWeek).toBeFocused()
    await expect(page.getByTestId('usage-day')).toHaveText(await previousWeek.getAttribute('aria-label') ?? '')
    await page.keyboard.press('ArrowRight')
    await expect(days.last()).toBeFocused()
    await expect(heatmap.locator('button[tabindex="0"]')).toHaveCount(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  })
})

test('a month starting in the final week fits the desktop heatmap', async ({ page }) => {
  const report: UsageReport = {
    timeZone: 'UTC', from: '2025-12-07', to: '2026-12-06',
    total: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, calls: 0 },
    days: [], models: [], projects: [],
  }
  await page.route((url) => url.pathname === '/api/usage', (route) => route.fulfill({ json: report }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/usage')
  const heatmap = page.getByTestId('usage-heatmap')
  await expect(heatmap.getByRole('button').last()).toHaveAttribute('data-date', report.to)
  await page.evaluate(() => document.fonts.ready)
  expect(await heatmap.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
  await expect(page.getByTestId('usage-heatmap-fade-start')).toHaveCount(0)
  await expect(page.getByTestId('usage-heatmap-fade-end')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
})

test('on a phone only the heatmap scrolls, and hints follow both edges and keyboard navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/usage')
  const heatmap = page.getByTestId('usage-heatmap')
  const start = page.getByTestId('usage-heatmap-fade-start')
  const end = page.getByTestId('usage-heatmap-fade-end')
  const oldest = heatmap.getByRole('button').first()
  const newest = heatmap.getByRole('button').last()
  await expect(newest).toBeAttached()
  await expect.poll(() => heatmap.evaluate((node) => node.scrollWidth - node.clientWidth - node.scrollLeft)).toBeLessThanOrEqual(1)
  expect(await heatmap.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
  await expect(start).toBeVisible()
  await expect(end).toHaveCount(0)

  await heatmap.evaluate((node) => { node.scrollLeft = (node.scrollWidth - node.clientWidth) / 2 })
  await expect(start).toBeVisible()
  await expect(end).toBeVisible()

  await page.getByRole('link', { name: 'Back to chat' }).focus()
  await page.keyboard.press('Tab')
  await expect(newest).toBeFocused()
  await page.keyboard.press('Home')
  await expect(oldest).toBeFocused()
  await expect(oldest).toBeInViewport({ ratio: 1 })
  await expect(start).toHaveCount(0)
  await expect(end).toBeVisible()

  await page.keyboard.press('End')
  await expect(newest).toBeFocused()
  await expect(newest).toBeInViewport({ ratio: 1 })
  await expect(start).toBeVisible()
  await expect(end).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
})
