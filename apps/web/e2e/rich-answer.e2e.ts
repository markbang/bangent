import { expect, test } from '@playwright/test'
import type { Locator } from '@playwright/test'
import { rm, writeFile } from 'node:fs/promises'
import tokens from '../../../docs/design/tokens.json' with { type: 'json' }
import { capture, expectChatSurface, expectPresented, rgb } from './capture'
import { e2eRoot, ownerState } from './owner'
import { ownerClient } from './owner-client'
import { studio } from './studio-fixture'

const next = `${e2eRoot}/next-reply.json`

// Keep the real header, scroll port, jump button and composer around each reading position.
async function readPart(target: Locator, name: string) {
  if (!process.env.CHAT_UI_SCREENSHOT_DIR) {return}
  const page = target.page()
  const thread = page.getByTestId('transcript-scroll')
  await expect(thread).toHaveAttribute('aria-busy', 'false')
  await target.scrollIntoViewIfNeeded()
  await thread.hover({ position: { x: 4, y: 4 } })
  const port = await target.evaluate(el => {
    const viewport = el.closest('[data-testid="transcript-scroll"]')!
    const { y, height } = viewport.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    const top = viewport.scrollTop
    const end = viewport.scrollHeight - viewport.clientHeight
    const center = top + box.y + box.height / 2 - (y + height / 2)
    return { top, end, destination: Math.max(0, Math.min(end, Math.round(center))) }
  })
  const { top, destination } = port
  if (destination !== top) {await page.mouse.wheel(0, destination - top)}
  await expect(target).toBeInViewport({ ratio: 1 })
  await expect.poll(() => thread.evaluate((el, goal) => Math.abs(el.scrollTop - goal), destination), { message: `${name} in ${JSON.stringify(port)}` }).toBeLessThanOrEqual(1)
  await expectPresented(target)
  const visible = await target.boundingBox()
  const scrollTop = await thread.evaluate(el => el.scrollTop)
  expect(Math.abs(scrollTop - destination)).toBeLessThanOrEqual(1)
  await writeFile(`${process.env.CHAT_UI_SCREENSHOT_DIR}/${name}.json`, JSON.stringify({ ...port, scrollTop, visible }))
  await capture(page, name)
}

test.use({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark' })
test.afterEach(async () => { await rm(next, { force: true }) })

test('a print worksheet recomputes in place across tabs and sends only the reviewed changes', async ({ browser, page, baseURL }) => {
  const { id } = await (await ownerClient(page.context(), baseURL!)).sessions.create({ project: 'app' })
  await page.goto(`/s/${id}`)
  const composer = page.getByTestId('composer-input')
  const send = page.getByTestId('send-button')
  await expect(composer).toBeEnabled()
  const fallback = '先各印两次，飞鸟十二张、苔藓八张。'
  await writeFile(next, JSON.stringify({ text: fallback, program: studio }))
  await composer.fill('帮我排版画印制单，我想在对话里改印次。')
  await send.click()
  const sheet = page.getByTestId('openui')
  const heading = sheet.getByRole('heading', { level: 3 })
  await expect(sheet).toBeVisible()
  await expect(heading).toHaveAccessibleName('版画工作室 · 2 款各印 2 次')
  await expect(page.getByTestId('assistant-text')).not.toContainText(fallback)
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  if (process.env.CHAT_UI_SCREENSHOT_DIR) {
    for (const touch of [false, true]) {
      const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }
      const reader = await browser.newPage({ baseURL, storageState: ownerState, locale: 'zh-CN', viewport, hasTouch: touch, isMobile: touch })
      try {
        await reader.goto(`/s/${id}`)
        await expect(reader.getByRole('slider', { name: '印次' })).toHaveValue('2')
        for (const colorScheme of ['light', 'dark'] as const) {
          await reader.emulateMedia({ colorScheme })
          await expect(reader.locator('html')).toHaveCSS('color-scheme', colorScheme)
          await expectChatSurface(reader, colorScheme)
          const paper = reader.getByRole('combobox', { name: '纸张' })
          for (const field of [reader.getByLabel('印制日'), paper.locator('..'), reader.getByLabel('批注')]) {
            await expect(field).toHaveCSS('background-color', rgb(tokens.color[colorScheme].surface2))
            await expect(field).toHaveCSS('border-color', rgb(tokens.color[colorScheme].hairline))
          }
          expect(await reader.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
          const name = `worksheet-${viewport.width}-${colorScheme}`
          await readPart(reader.getByRole('table', { name: '印张分布' }), `${name}-bars`)
          await readPart(paper, name)
          if (colorScheme === 'light') {
            await readPart(reader.getByRole('heading', { name: '版画工作室 · 2 款各印 2 次' }), `${name}-title`)
          }
        }
        const proof = reader.getByRole('button', { name: '试印' })
        if (touch) {await proof.tap()} else {await proof.click()}
        await readPart(reader.getByRole('heading', { name: '版画工作室 · 2 款各印 1 次' }), `worksheet-${viewport.width}-dark-proof`)
      } finally {await reader.close()}
    }
  }
  const sent: Array<unknown> = []
  const leaks: Array<string> = []
  const note = '右上角另加版号'
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === `/api/sessions/${id}/prompt` && request.method() === 'POST') {sent.push(request.postDataJSON())}
    else if (`${url.href}\n${request.postData()}`.includes(note) || url.href.includes(encodeURIComponent(note))) {leaks.push(url.pathname)}
  })
  const slider = sheet.getByRole('slider', { name: '印次' })
  const add = sheet.getByRole('button', { name: '将修改带入消息' })
  const select = sheet.getByRole('combobox', { name: '纸张' })
  const graph = sheet.getByRole('tab', { name: '图示' })
  const list = sheet.getByRole('tab', { name: '印制单' })
  const fold = sheet.getByRole('button', { name: '制版记录' })
  await expect(add).toBeDisabled()
  for (const target of [slider, select, graph, add, fold, sheet.getByRole('button', { name: '复制印张数' })]) {
    const rect = await target.boundingBox()
    expect(rect?.width).toBeGreaterThanOrEqual(44)
    expect(rect?.height).toBeGreaterThanOrEqual(44)
  }
  const bars = sheet.getByRole('table', { name: '印张分布' })
  await expect(bars.getByRole('row')).toHaveText(['飞鸟12', '苔藓8'])
  await sheet.getByRole('button', { name: '试印' }).tap()
  await expect(slider).toHaveValue('1')
  await expect(heading).toHaveAccessibleName('版画工作室 · 2 款各印 1 次')
  await sheet.getByRole('button', { name: '恢复印次' }).tap()
  await expect(slider).toHaveValue('2')
  await expect(heading).toHaveAccessibleName('版画工作室 · 2 款各印 2 次')
  await slider.press('ArrowRight')
  await expect(slider).toBeFocused()
  await expect(slider).toHaveAttribute('aria-valuetext', '3 次')
  await expect(heading).toHaveAccessibleName('版画工作室 · 2 款各印 3 次')
  await expect(sheet.getByText('印张：30', { exact: true })).toBeVisible()
  const rows = sheet.getByRole('region', { name: '图版 · 印张' })
  await expect(rows.getByRole('cell')).toHaveText(['18', '12'])
  await expect(bars.getByRole('row')).toHaveText(['飞鸟18', '苔藓12'])
  await readPart(bars, 'worksheet-recomputed')
  await sheet.getByRole('radio', { name: '新稿' }).tap()
  await expect(rows).toHaveCount(0)
  await expect(heading).toHaveAccessibleName('版画工作室 · 暂无图版')
  await expect(sheet.getByText('印张：0', { exact: true })).toBeVisible()
  await expect(sheet.getByText('暂无符合条件的数据。').filter({ visible: true })).toHaveCount(2)
  await sheet.getByRole('radio', { name: '全部' }).tap()
  await select.selectOption('粗纹')
  await sheet.getByLabel('印制日').fill('2027-02-12')
  await sheet.getByRole('button', { name: '切换留样' }).tap()
  await expect(sheet.getByRole('checkbox', { name: '留样' })).toBeChecked()
  await sheet.getByLabel('批注').fill(note)
  await list.press('ArrowRight')
  await expect(graph).toBeFocused()
  await expect(graph).toHaveAttribute('aria-selected', 'true')
  const panel = sheet.getByRole('tabpanel', { name: '图示' })
  await expect(panel.locator('svg[role=img]')).toHaveCount(5)
  await expect(panel.locator('polygon')).toHaveCount(1)
  await expect(panel.locator('polyline')).toHaveCount(2)
  await expect(panel.locator('path')).toHaveCount(4)
  await expect(panel.locator('figure')).toHaveCount(5)
  for (const [index, part] of (await panel.locator('figure').all()).entries()) {
    await readPart(part, `worksheet-graphs-${index + 1}`)
  }
  await expect(graph).toBeFocused()
  const margin = panel.getByLabel('留白')
  await margin.fill('')
  await expect(margin).toHaveAttribute('aria-invalid', 'true')
  await expect(panel.getByRole('img', { name: /套印定位/ })).toHaveCount(0)
  await expect(add).toBeDisabled()
  await margin.fill('8')
  await expect(panel.getByRole('img', { name: /套印定位/ }).locator('rect')).toHaveAttribute('x', '8')
  await list.tap()
  await expect(sheet.getByLabel('批注')).toHaveValue(note)
  await fold.tap()
  await expect(sheet.getByText('纸张：粗纹')).toBeVisible()
  await expect(sheet.locator('strong').filter({ hasText: '编号' })).toBeVisible()
  await sheet.getByLabel('工具第 1 项').fill('刮板')
  await sheet.getByRole('checkbox', { name: '勾选第 1 项' }).tap()
  await expect(sheet.getByText('已备：1')).toBeVisible()
  await fold.tap()
  await fold.tap()
  await expect(sheet.getByLabel('工具第 1 项')).toHaveValue('刮板')
  expect(await sheet.evaluate(el => el.clientWidth === el.scrollWidth)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.clientWidth === document.documentElement.scrollWidth)).toBe(true)
  await add.tap()
  await expect(composer).toBeFocused()
  await expect(page.getByTestId('composer')).toContainText(note)
  await slider.press('ArrowRight')
  await expect(page.getByTestId('composer')).not.toContainText(note)
  await add.tap()
  await expect(page.getByTestId('composer')).toContainText('印次：4')
  expect(sent).toEqual([])
  expect(leaks).toEqual([])
  await send.click()
  await expect(page.getByTestId('user-message').last()).toContainText(note)
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ behavior: 'answerEdit', answerEdit: { changes: [
    { name: 'run', value: 4 }, { name: 'day', value: '2027-02-12' }, { name: 'paper', value: '粗纹' },
    { name: 'proof', value: true }, { name: 'notes', value: note }, { name: 'margin', value: 8 },
    { name: 'items', value: [{ text: '刮板', checked: true }] },
  ] } })
  await page.reload()
  await expect(slider).toHaveValue('4')
  await expect(heading).toHaveAccessibleName('版画工作室 · 2 款各印 4 次')
  await expect(sheet.getByLabel('批注')).toHaveValue(note)
  await expect(bars.getByRole('row')).toHaveText(['飞鸟24', '苔藓16'])
  await expect(add).toBeDisabled()
  await readPart(bars, 'worksheet-reopened')
  await readPart(sheet.getByLabel('批注'), 'worksheet-reopened-notes')
})
