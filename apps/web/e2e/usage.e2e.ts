import { expect, test } from '@playwright/test'

test('the rail opens usage: a year of days in one tab stop that arrows move through', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Usage', exact: true }).first().click()
  await expect(page).toHaveURL(/\/usage$/)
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

test('on a phone the heatmap scrolls inside itself from the newest week, never the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/usage')
  const heatmap = page.getByTestId('usage-heatmap')
  await expect(heatmap.getByRole('button').first()).toBeAttached()
  await expect.poll(() => heatmap.evaluate((node) => node.scrollWidth - node.clientWidth - node.scrollLeft)).toBeLessThanOrEqual(1)
  expect(await heatmap.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
})
