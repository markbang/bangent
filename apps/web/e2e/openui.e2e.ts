import { expect, test } from '@playwright/test'
import type { Page, Request } from '@playwright/test'
import { budgetPrompt, discussionPrompt, itineraryPrompt } from './openui-fixtures'

async function send(page: Page, prompt: string) {
  await expect(page.getByTestId('empty-state')).toBeVisible()
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  const input = page.getByTestId('composer-input')
  await expect(async () => {
    await input.fill(prompt)
    await expect(page.getByTestId('send-button')).toBeEnabled({ timeout: 500 })
  }).toPass()
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('user-message')).toHaveText(prompt)
}

async function answer(page: Page, prompt: string) {
  await send(page, prompt)
  const widget = page.getByTestId('openui')
  await expect(widget).toHaveAttribute('aria-busy', 'true')
  await expect(widget).toHaveAttribute('aria-busy', 'false')
  await expect(page.getByTestId('turn-metrics')).toBeVisible()
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready.then(() => {}))
  return widget
}

async function capture(page: Page, name: 'budget-before' | 'budget-after' | 'itinerary-before' | 'itinerary-after') {
  const thread = page.getByTestId('message-list')
  await expect(thread.getByTestId('user-message')).toHaveCount(1)
  await expect(thread.getByTestId('openui')).toBeInViewport({ ratio: 0.99 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await thread.screenshot({ path: `test-results/openui/${name}.png`, animations: 'disabled', caret: 'hide' })
}

async function localOnly(page: Page, action: () => Promise<void>) {
  const requests: Array<string> = []
  const record = (request: Request) => {
    const url = new URL(request.url())
    // The transcript acknowledges a visible result and refreshes the rail independently of edits.
    if (url.origin === new URL(page.url()).origin) {
      if (request.method() === 'GET' && url.pathname === '/api/sessions' && url.search === '?limit=1') {return}
      if (request.method() === 'POST' && url.pathname.endsWith('/result/ack')) {return}
    }
    requests.push(`${request.method()} ${url.pathname}`)
  }
  page.on('request', record)
  await action()
  page.off('request', record)
  expect(requests).toEqual([])
}

test.describe('OpenUI on desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', locale: 'zh-CN' })

  test('a discussion stays code, a requested budget recalculates and does not travel between chats', async ({ page }) => {
    const chunks: Array<string> = []
    page.on('request', request => {
      if (/\/openui-view-[^/]+\.js$/.test(request.url())) {chunks.push(request.url())}
    })
    await page.goto('/')
    await send(page, discussionPrompt)
    await expect(page.getByTestId('code-block')).toContainText('Input($budget')
    await page.reload()
    await expect(page.getByTestId('code-block')).toContainText('Input($budget')
    await expect(page.getByTestId('openui')).toHaveCount(0)
    expect(chunks).toEqual([])
    const rail = page.locator('aside')
    await rail.getByTestId('new-chat').click()
    const widget = await answer(page, budgetPrompt)
    expect(chunks.length).toBeGreaterThan(0)
    const budget = widget.getByLabel('总预算（元）')
    const people = widget.getByLabel('人数')
    await expect(budget).toHaveValue('6000')
    await expect(widget).toContainText('人均 · ¥3000')
    await capture(page, 'budget-before')
    await localOnly(page, async () => {
      await budget.fill('8400')
      await expect(widget).toContainText('住宿 · ¥3360')
      await expect(widget).toContainText('交通与餐饮 · ¥5040')
      await expect(widget).toContainText('人均 · ¥4200')
      await budget.press('Tab')
      await expect(people).toBeFocused()
      await expect(people).toHaveCSS('outline-style', 'solid')
      await people.fill('3')
      await expect(widget).toContainText('人均 · ¥2800')
      await capture(page, 'budget-after')
    })
    await rail.getByTestId('session-row').filter({ hasText: 'Explain the openui-live' }).first().click()
    await expect(page.getByTestId('code-block')).toContainText('Input($budget')
    await expect(widget).toHaveCount(0)
    await rail.getByTestId('session-row').filter({ hasText: '杭州旅行预算' }).first().click()
    await expect(budget).toHaveValue('6000')
    await expect(people).toHaveValue('2')
    await page.reload()
    await expect(widget).toContainText('人均 · ¥3000')
  })
})

test.describe('OpenUI on touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark', locale: 'en-US' })

  test('itinerary checks are local, tappable and keyboard accessible', async ({ page }) => {
    await page.goto('/')
    const widget = await answer(page, itineraryPrompt)
    const market = widget.getByRole('checkbox', { name: /Borough Market/ })
    const museum = widget.getByRole('checkbox', { name: /Tate Modern/ })
    await expect(market).not.toBeChecked()
    expect((await market.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await capture(page, 'itinerary-before')
    await localOnly(page, async () => {
      await market.tap()
      await expect(market).toBeChecked()
      await museum.focus()
      await museum.press('Space')
      await expect(museum).toBeChecked()
      await expect(widget.getByRole('checkbox', { name: /Thames Path/ })).not.toBeChecked()
      await capture(page, 'itinerary-after')
    })
    await page.reload()
    await expect(market).not.toBeChecked()
    await expect(museum).not.toBeChecked()
  })
})
