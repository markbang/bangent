import { expect, test } from '@playwright/test'
import type { Page, Request } from '@playwright/test'
import { rm, writeFile } from 'node:fs/promises'
import { e2eRoot } from './owner'
import { budgetPrompt, budgetReply, discussionPrompt, itineraryPrompt, itineraryReply } from './openui-fixtures'

const nextReply = `${e2eRoot}/next-reply.json`
test.afterEach(async () => { await rm(nextReply, { force: true }) })

async function send(page: Page, prompt: string, text: string, options: { legacy?: boolean; program?: string; stream?: boolean } = {}) {
  await writeFile(nextReply, JSON.stringify({ text, ...options }))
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

async function answer(page: Page, prompt: string, text: string) {
  await send(page, prompt, text, { legacy: true })
  const widget = page.getByTestId('openui')
  await page.waitForFunction(() => document.querySelector('[data-testid="openui"][aria-busy="true"]') !== null)
  await expect(widget).toHaveAttribute('aria-busy', 'false')
  await expect(page.getByTestId('turn-metrics')).toBeVisible()
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready.then(() => {}))
  return widget
}

async function capture(page: Page, name: 'budget-before' | 'budget-after' | 'itinerary-before' | 'itinerary-after') {
  const thread = page.getByTestId('message-list')
  await expect(thread.getByTestId('user-message')).toHaveCount(1)
  const reply = thread.getByTestId('assistant-text')
  await expect(reply.getByTestId('openui')).toBeInViewport({ ratio: 0.99 })
  await expect(reply).not.toContainText(/```|openui-live|root = Col|初始预算|Start at Borough/)
  expect(await reply.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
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

  test('a natural question streams a readable answer, then offers local edits on the completed Pi reply', async ({ page }) => {
    const prompt = '周六带爸妈逛杭州，少走路'
    const text = '上午 09:30 在湖滨码头坐船，午餐 12:00 在码头旁吃饭。'
    const program = `root = Col([hours, route])
$start = "09:30"
$meal = "12:00"
hours = Row([morning, lunch])
morning = Input($start, "上午时间", "text")
lunch = Input($meal, "午餐时间", "text")
route = Text("在湖滨码头坐船，午餐在码头旁吃饭。")`
    await page.goto('/')
    await send(page, prompt, text, { program, stream: true })
    const reply = page.getByTestId('assistant-text')
    await expect(reply).toHaveText(text)
    const start = reply.getByLabel('上午时间')
    await expect(start).toHaveValue('09:30')
    await expect(reply).not.toContainText(/09:30|12:00|root =|⟪/)
    await page.reload()
    await expect(start).toHaveValue('09:30')
    await start.fill('10:30')
    await expect(reply.getByLabel('午餐时间')).toHaveValue('12:00')
    await expect(page.getByTestId('send-button')).toBeDisabled()
    await reply.getByRole('button', { name: '将修改带入消息' }).click()
    const change = '上午时间：10:30'
    await expect(page.getByTestId('composer')).toContainText(change)
    await page.getByTestId('send-button').click()
    await expect(page.getByTestId('user-message')).toHaveText([prompt, change])
    await expect(reply.last()).toHaveText(`ack: ${change}`)
    await expect(start).toHaveValue('10:30')
    await expect(page.getByRole('button', { name: '将修改带入消息' })).toBeDisabled()
    await page.reload()
    await expect(start).toHaveValue('10:30')
    await expect(page.getByRole('button', { name: '将修改带入消息' })).toBeDisabled()
  })

  test('a discussion stays code, a requested budget recalculates and does not travel between chats', async ({ page }) => {
    const chunks: Array<string> = []
    page.on('request', request => {
      if (/\/openui-view-[^/]+\.js$/.test(request.url())) {chunks.push(request.url())}
    })
    await page.goto('/')
    await send(page, discussionPrompt, budgetReply)
    const example = budgetReply.split('```openui-live\n')[1].split('\n```')[0]
    const code = page.getByTestId('code-block').locator('code')
    await expect(code).toHaveText(example)
    expect(await code.textContent()).toBe(example)
    await page.reload()
    await expect(code).toHaveText(example)
    await expect(page.getByTestId('openui')).toHaveCount(0)
    expect(chunks).toEqual([])
    const rail = page.locator('aside')
    await rail.getByTestId('new-chat').click()
    const widget = await answer(page, budgetPrompt, budgetReply)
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
      await expect(budget).toHaveValue('8400')
      await expect(people).toHaveValue('3')
      const reply = page.getByTestId('assistant-text')
      await expect(reply.locator('p')).toHaveText(['住宿 · ¥3360', '交通与餐饮 · ¥5040', '人均 · ¥2800'])
      await expect(reply).not.toContainText(/6000|2400|3600|3000|4200/)
      await capture(page, 'budget-after')
    })
    await rail.getByTestId('session-row').filter({ hasText: 'Explain the openui-live' }).first().click()
    await expect(page.getByTestId('code-block')).toContainText('Input($budget')
    await expect(widget).toHaveCount(0)
    await rail.getByTestId('session-row').filter({ hasText: budgetPrompt }).first().click()
    await expect(budget).toHaveValue('6000')
    await expect(people).toHaveValue('2')
    await page.reload()
    await expect(widget).toContainText('人均 · ¥3000')
  })

  test('Stop, reopen and find the readable answer without flashing the program', async ({ page }) => {
    await page.addInitScript(() => {
      const watch = new MutationObserver(() => {
        for (const node of document.querySelectorAll('[data-testid="assistant-text"]')) {
          if (/`|openui-live|root =|\$budget/.test(node.textContent ?? '')) {document.documentElement.dataset.programVisible = 'yes'}
        }
      })
      watch.observe(document, { childList: true, characterData: true, subtree: true })
    })
    await page.goto('/')
    await send(page, budgetPrompt, budgetReply, { legacy: true })
    await page.waitForFunction(() => document.querySelector('[data-testid="openui"][aria-busy="true"] input:disabled') !== null)
    await expect(page.getByTestId('openui').getByLabel('总预算（元）')).toBeDisabled()
    await page.getByTestId('stop-button').click()
    const text = budgetReply.split('\n')[0]
    const thread = page.getByTestId('message-list')
    await expect(thread.getByTestId('reply-note')).toBeVisible()
    await expect(thread.getByTestId('openui')).toHaveCount(0)
    await expect(thread.getByTestId('assistant-text')).toHaveText(text)
    await expect(page.locator('html')).not.toHaveAttribute('data-program-visible', 'yes')
    await thread.screenshot({ path: 'test-results/openui/budget-stopped.png', animations: 'disabled', caret: 'hide' })
    await page.reload()
    await expect(thread.getByTestId('assistant-text')).toHaveText(text)
    await page.getByTestId('transcript-search-trigger').click()
    await page.getByTestId('transcript-search-input').fill('初始预算')
    await expect(page.getByTestId('transcript-search-count')).toHaveText('0 / 1')
    await page.getByTestId('transcript-search-next').click()
    const location = page.getByTestId('history-location')
    await expect(location.getByTestId('search-match')).toHaveText('初始预算')
    await expect(location.getByTestId('assistant-text')).toHaveText(text)
    await expect(page.locator('html')).not.toHaveAttribute('data-program-visible', 'yes')
  })

  test('an unavailable rendering chunk leaves only plain text', async ({ page }) => {
    await page.route('**/openui-view-*.js', route => route.abort())
    await page.goto('/')
    await send(page, budgetPrompt, budgetReply, { legacy: true })
    await expect(page.getByTestId('turn-metrics')).toBeVisible()
    await expect(page.getByTestId('assistant-text')).toHaveText(budgetReply.split('\n')[0])
    await expect(page.getByTestId('openui')).toHaveCount(0)
  })
})

test.describe('OpenUI on touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark', locale: 'en-US' })

  test('itinerary checks are local, tappable and keyboard accessible', async ({ page }) => {
    await page.goto('/')
    const widget = await answer(page, itineraryPrompt, itineraryReply)
    const market = widget.getByRole('checkbox', { name: /Borough Market/ })
    const museum = widget.getByRole('checkbox', { name: /Tate Modern/ })
    await expect(market).not.toBeChecked()
    await expect(widget.getByRole('checkbox')).toHaveCount(3)
    expect((await market.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await capture(page, 'itinerary-before')
    await localOnly(page, async () => {
      await market.tap()
      await expect(market).toBeChecked()
      await museum.focus()
      await museum.press('Space')
      await expect(museum).toBeChecked()
      await expect(market).toBeChecked()
      await expect(widget.getByRole('checkbox', { name: /Thames Path/ })).not.toBeChecked()
      await capture(page, 'itinerary-after')
    })
    await page.reload()
    await expect(market).not.toBeChecked()
    await expect(museum).not.toBeChecked()
  })
})
