import { expect, test } from '@playwright/test'
import type { SessionSnapshot } from '@bangent/sdk'
import type { Page } from '@playwright/test'
import { loginOwner, ownerClient, signInAgain } from './owner-client'
import { budgetPrompt, budgetReply, discussionPrompt } from './openui-fixtures'

const question = '周六带爸妈逛杭州，少走路'
const answer = '上午 09:30 在湖滨码头坐船游西湖。午餐 12:00 在码头旁吃杭帮菜，下午打车回酒店休息。'
const program = `root = Col([heading, stops, rest])
$start = "09:30"
$meal = "12:00"
heading = Title("周六 · 西湖轻松游")
stops = Row([first, noon])
first = Col([morning, cruise])
morning = Input($start, "上午时间", "text")
cruise = Text("到湖滨码头坐船游西湖，少走路。")
noon = Col([lunch, food])
lunch = Input($meal, "午餐时间", "text")
food = Text("在码头旁吃杭帮菜。")
rest = Text("下午打车回酒店休息。")`

const turn = (prompt: string, text: string, view?: string) => [
  { role: 'user', content: prompt, timestamp: 1 },
  { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', timestamp: 2,
    ...(view && { interactiveReply: false, bangentView: { version: 2, program: view } }) },
]

async function withReply(page: Page, baseURL: string, prompt: string, text: string, view: string) {
  const api = (await ownerClient(page.context(), baseURL)).sessions
  const { id } = await api.create({ project: 'app' })
  await page.route(`**/api/sessions/${id}?compact=1&openui=2`, async route => {
    const response = await route.fetch()
    const json = await response.json()
    json.view.messages = turn(prompt, text, view)
    await route.fulfill({ response, json })
  })
  await page.goto(`/s/${id}`)
  await expect(page.getByTestId('composer-input')).toBeEnabled()
  return id
}

test.use({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } })

test('reply edits never enter draft sync; only an explicitly staged, sent diff reaches the prompt', async ({ page, baseURL }) => {
  const api = (await ownerClient(page.context(), baseURL!)).sessions
  const { id } = await api.create({ project: 'app' })
  const other = await api.create({ project: 'app' })
  await api.prompt(other.id, { text: '另一个任务' })
  const sentinel = `未发送-${crypto.randomUUID()}`
  const changed = '10:30'
  let stage = 'question'
  let count = 0
  const hits: Array<string> = []
  const requests: Array<{ stage: string; method: string; path: string; text?: string; attachments?: number }> = []
  page.context().on('request', request => {
    count++
    const url = new URL(request.url())
    const path = url.pathname.replace(id, ':session').replace(other.id, ':other')
    const raw = request.postData() ?? ''
    const sent = `${url.href}\n${raw}\n${JSON.stringify(request.headers())}`
    for (const value of [sentinel, changed]) {
      if (sent.includes(value) || sent.includes(encodeURIComponent(value))) {hits.push(`${stage} ${request.method()} ${path} ${value}`)}
    }
    if (path.endsWith('/draft') || path.endsWith('/prompt')) {
      const body = request.postDataJSON()
      requests.push({ stage, method: request.method(), path, text: body.draft ?? body.text, attachments: body.attachments?.length })
    }
  })
  const input = page.getByTestId('composer-input')
  const send = page.getByTestId('send-button')
  const start = page.getByLabel('上午时间')
  const add = page.getByRole('button', { name: '将修改带入消息' })
  const remove = page.getByRole('button', { name: '移除修改', exact: true })
  const composer = page.getByTestId('composer')
  const capture = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })
  await page.goto(`/s/${id}`)
  await expect(input).toBeEnabled()
  await input.fill(question)
  await send.click()
  await expect(page.getByTestId('user-message')).toHaveText(question)
  await expect(page.getByTestId('assistant-message')).toBeVisible()
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  // Only the completed reply in the compact GET is a fixture. Draft and prompt writes use the product API.
  await page.route(`**/api/sessions/${id}?compact=1&openui=2`, async route => {
    const response = await route.fetch()
    const json: SessionSnapshot = await response.json()
    const reply = json.view.messages.find(item => item.role === 'assistant')
    if (!reply || reply.stopReason !== 'stop') {throw new Error('Expected a completed fake reply')}
    Object.assign(reply, { content: [{ type: 'text', text: answer }], interactiveReply: false, bangentView: { version: 2, program } })
    await route.fulfill({ response, json })
  })
  stage = 'edit'
  await page.reload()
  await expect(start).toHaveValue('09:30')
  await expect(add).toBeDisabled()
  await expect(page.getByTestId('assistant-text')).not.toContainText(/09:30|root =/)
  const noon = page.getByLabel('午餐时间')
  expect((await start.boundingBox())?.y).toBe((await noon.boundingBox())?.y)
  expect((await start.boundingBox())!.x).toBeLessThan((await noon.boundingBox())!.x)
  await capture('before')
  await start.fill(sentinel)
  await expect(send).toBeDisabled()
  await start.press('Enter')
  await expect(remove).toHaveCount(0)
  await add.click()
  await expect(input).toBeFocused()
  await expect(composer).toContainText(sentinel)
  await expect(send).toBeEnabled()
  stage = 'preview-and-sync'
  const draft = '还想看看日落'
  const sync = page.waitForRequest(request => request.url().endsWith('/draft') && request.postDataJSON().draft === draft)
  const previewAt = Date.now()
  await input.fill(draft)
  await sync
  const syncAfterMs = Date.now() - previewAt
  await expect(remove).toBeVisible()
  await capture('cancel-before')
  stage = 'cancel'
  await remove.click()
  await expect(input).toHaveValue(draft)
  await expect(input).toBeFocused()
  await expect(composer).not.toContainText(sentinel)
  await capture('cancel-after')
  await send.click()
  await expect(page.getByTestId('user-message').last()).toHaveText(draft)
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  stage = 'switch'
  await add.click()
  await input.fill('切换前的普通草稿')
  await page.locator('aside').getByTestId('session-row').filter({ hasText: '另一个任务' }).click()
  await expect(page).toHaveURL(`/s/${other.id}`)
  await expect(input).toBeEnabled()
  await expect(remove).toHaveCount(0)
  await expect(input).toHaveValue('')
  await page.goBack()
  await expect(start).toHaveValue('09:30')
  await expect(remove).toHaveCount(0)
  stage = 'leave'
  await start.fill(sentinel)
  await add.click()
  await input.fill('离页前的普通草稿')
  await page.reload()
  await expect(start).toHaveValue('09:30')
  await expect(remove).toHaveCount(0)
  stage = 'review'
  await input.fill('下午可以怎么安排？')
  await page.getByRole('button', { name: '打开文件', exact: true }).click()
  await page.getByText('README.md', { exact: true }).first().click()
  await page.getByRole('button', { name: '引用到消息' }).click()
  await page.getByRole('button', { name: '关闭文件', exact: true }).first().click()
  await page.getByTestId('attach-input').setInputFiles({ name: '路线.txt', mimeType: 'text/plain', buffer: Buffer.from('湖滨') })
  await start.fill(sentinel)
  await add.click()
  await start.fill(changed)
  await expect(remove).toHaveCount(0)
  await expect(page.getByLabel('午餐时间')).toHaveValue('12:00')
  await start.press('Tab')
  await page.keyboard.press('Tab')
  await expect(add).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(input).toBeFocused()
  const preview = '我的修改：\n上午时间：10:30'
  await expect(composer.getByRole('status').filter({ hasText: changed })).toHaveText(preview)
  await expect(composer).not.toContainText(/午餐|09:30|\$start|root =/)
  await expect(input).toHaveValue('下午可以怎么安排？')
  await expect(page.getByRole('button', { name: '移除引用 README.md' })).toBeVisible()
  await expect(page.getByTestId('attachment-name')).toHaveText('路线.txt')
  await capture('preview')
  await input.fill('!echo command')
  await expect(send).toBeDisabled()
  await input.fill('下午可以怎么安排？')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(remove).toBeVisible()
  expect(hits).toEqual([])
  stage = 'send'
  await send.click()
  await expect(remove).toHaveCount(0)
  await expect(page.getByTestId('user-message').last()).toContainText(preview)
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await capture('sent')
  const prompts = requests.filter(request => request.path.endsWith('/prompt'))
  expect(prompts.map(request => request.text)).toEqual([question, draft, `@README.md 下午可以怎么安排？\n\n${preview}`])
  expect(prompts.at(-1)?.attachments).toBe(1)
  expect(hits).toEqual(['send POST /api/sessions/:session/prompt 10:30'])
  await test.info().attach('network', { body: JSON.stringify({ count, sentinel, syncAfterMs, requests, hits }, null, 2), contentType: 'application/json' })
})

test('an invalid view falls back to prose; an explicit source example and v1 keep their meanings', async ({ page, baseURL }) => {
  const api = (await ownerClient(page.context(), baseURL!)).sessions
  const { id } = await api.create({ project: 'app' })
  await page.route(`**/api/sessions/${id}?compact=1&openui=2`, async route => {
    const response = await route.fetch()
    const json = await response.json()
    json.view.messages = [...turn(budgetPrompt, budgetReply), ...turn(discussionPrompt, budgetReply),
      ...turn(question, answer, `${program}\nexternal = Action("unsupported")`)]
    await route.fulfill({ response, json })
  })
  await page.goto(`/s/${id}`)
  await expect(page.getByTestId('openui')).toHaveCount(1)
  await page.getByLabel('人数').fill('3')
  await expect(page.getByTestId('openui')).toContainText('人均 · ¥2000')
  await expect(page.getByTestId('code-block').locator('code')).toHaveText(budgetReply.split('```openui-live\n')[1].split('\n```')[0])
  await expect(page.getByTestId('assistant-text').last()).toHaveText(answer)
  await expect(page.getByRole('button', { name: '将修改带入消息' })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('fallback.png') })
})

test('a typed payment date is reviewed once and a refused send can be retried with the same id', async ({ page, baseURL }) => {
  const view = `root = Col([subject, opening, body, due, closing])
$date = "15 日"
subject = Title("关于上月服务款的提醒")
opening = Text("您好，")
body = Text("上月服务款尚未到账，烦请在以下日期前安排付款。")
due = Input($date, "付款日期", "text")
closing = Text("如已付款，请忽略此邮件。谢谢！")`
  const id = await withReply(page, baseURL!, '帮我写封催款邮件', '您好，请于 15 日前安排支付上月服务款。如已付款，请忽略。', view)
  const date = page.getByLabel('付款日期')
  const add = page.getByRole('button', { name: '将修改带入消息' })
  const send = page.getByTestId('send-button')
  const attempts: Array<{ requestId: string; text: string }> = []
  await page.route(`**/sessions/${id}/prompt`, async route => {
    const { requestId, text } = route.request().postDataJSON()
    attempts.push({ requestId, text })
    if (attempts.length === 1) {
      await route.fulfill({ status: 409, json: { error: { code: 'pi-refused', message: '请重试发送' } } })
    } else {await route.continue()}
  })
  await date.fill('https://example.test')
  await date.press('Tab')
  await expect(date).toHaveAttribute('aria-invalid', 'true')
  await expect(add).toBeDisabled()
  await date.fill('18 日')
  await expect(date).not.toHaveAttribute('aria-invalid', 'true')
  await add.click()
  const preview = '我的修改：\n付款日期：18 日'
  await expect(page.getByTestId('composer').getByRole('status').filter({ hasText: '18 日' })).toHaveText(preview)
  await expect(page.getByTestId('assistant-text')).not.toContainText('15 日')
  expect(attempts).toEqual([])
  await page.screenshot({ path: test.info().outputPath('date.png') })
  await send.click()
  const pending = page.getByTestId('pending-message')
  await expect(pending).toContainText(preview)
  await expect(pending).toContainText('请重试发送')
  await page.screenshot({ path: test.info().outputPath('refused.png') })
  await pending.getByRole('button', { name: '重试' }).click()
  await expect(pending).toHaveCount(0)
  await expect(page.getByTestId('user-message').last()).toHaveText(preview)
  expect(attempts[0].requestId).toBeTruthy()
  expect(attempts).toEqual([{ requestId: attempts[0].requestId, text: preview }, attempts[0]])
  await test.info().attach('retry', { body: JSON.stringify(attempts), contentType: 'application/json' })
})

test.describe('narrow touch layout', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' })

  test('short choices, quantities and checks update one result by touch or keyboard', async ({ page, baseURL }) => {
    const view = `root = Col([title, inputs, quantity, dough, method])
$count = 2
$extra = false
$mode = "手擀"
title = Title("家常面条")
inputs = Row([people, add])
people = Input($count, "人数", "number")
add = Checkbox($extra, "加量", false)
quantity = Text("面粉 " + @Round($count * ($extra ? 125 : 100), 1) + " 克")
dough = RadioGroup($mode, ["手擀", "压面机", "手工拉面"], "成型方式")
method = Text($mode == "手擀" ? "擀薄后切条" : ($mode == "压面机" ? "从厚到薄压三遍" : "抹油醒面后拉开"))`
    await withReply(page, baseURL!, '两个人在家做面条，需要多少面粉？', '两人用面粉 200 克，手擀切条。', view)
    const widget = page.getByTestId('openui')
    const people = widget.getByLabel('人数')
    const extra = widget.getByRole('checkbox', { name: '加量' })
    const radios = widget.getByRole('radiogroup', { name: '成型方式' })
    const hand = radios.getByRole('radio', { name: '手擀' })
    const machine = radios.getByRole('radio', { name: '压面机' })
    const stage = widget.getByRole('button', { name: '将修改带入消息' })
    const composer = page.getByTestId('composer')
    await expect(widget.locator('p')).toHaveText(['面粉 200 克', '擀薄后切条'])
    expect((await people.boundingBox())!.y).toBeLessThan((await extra.boundingBox())!.y)
    for (const target of [people, extra, hand, machine, stage]) {
      expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      expect((await target.boundingBox())!.width).toBeGreaterThanOrEqual(44)
    }
    await people.fill('3')
    await extra.tap()
    await expect(widget).toContainText('面粉 375 克')
    await people.fill('')
    await expect(widget.locator('p').first()).toHaveText('—')
    await expect(stage).toBeDisabled()
    await people.fill('3')
    await people.press('Tab')
    await expect(extra).toBeFocused()
    await extra.press('Space')
    await expect(widget).toContainText('面粉 300 克')
    await extra.press('Tab')
    await expect(hand).toBeFocused()
    await hand.press('ArrowRight')
    await expect(machine).toBeChecked()
    await expect(machine).toBeFocused()
    await expect(machine).toHaveCSS('outline-style', 'solid')
    await expect(widget.locator('p')).toHaveText(['面粉 300 克', '从厚到薄压三遍'])
    await stage.tap()
    await expect(composer).not.toContainText('加量')
    await extra.tap()
    await expect(composer).not.toContainText('我的修改')
    await radios.getByRole('radio', { name: '手工拉面' }).tap()
    await expect(widget.locator('p')).toHaveText(['面粉 375 克', '抹油醒面后拉开'])
    await stage.tap()
    await expect(composer.getByRole('status').filter({ hasText: '我的修改' })).toHaveText('我的修改：\n人数：3\n加量：已勾选\n成型方式：手工拉面')
    expect(await widget.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: test.info().outputPath('linked-touch.png') })
  })
})

test.describe('login boundary', () => {
  test.use({ locale: 'en-US' })
  test('a replacement login cannot inherit an unsent preview', async ({ page, context, baseURL }) => {
    await context.clearCookies()
    await loginOwner(context, baseURL!)
    const sentinel = `未发送-${crypto.randomUUID()}`
    const hits: Array<string> = []
    context.on('request', request => {
      const payload = [request.url(), request.postData(), JSON.stringify(request.headers())].join('\n')
      if (payload.includes(sentinel) || payload.includes(encodeURIComponent(sentinel))) {hits.push(request.method())}
    })
    const id = await withReply(page, baseURL!, question, answer, program)
    await page.getByLabel('上午时间').fill(sentinel)
    await page.getByRole('button', { name: 'Add changes to message' }).click()
    await expect(page.getByTestId('composer')).toContainText(sentinel)
    await loginOwner(context, baseURL!)
    await page.bringToFront()
    await signInAgain(page)
    await page.goto(`/s/${id}`)
    await expect(page.getByLabel('上午时间')).toHaveValue('09:30')
    await expect(page.getByTestId('composer-input')).toHaveValue('')
    await expect(page.getByTestId('send-button')).toBeDisabled()
    await expect(page.getByTestId('composer')).not.toContainText(sentinel)
    expect(hits).toEqual([])
  })
})
