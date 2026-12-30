import { expect, test } from '@playwright/test'
import { rm, writeFile } from 'node:fs/promises'
import { e2eRoot } from './owner'
import type { Page } from '@playwright/test'
import { loginOwner, ownerClient, signInAgain } from './owner-client'
import { budgetPrompt, budgetReply, discussionPrompt } from './openui-fixtures'
import { capture } from './capture'
import { checkCurrent, fields, preview, watchReload } from './idle-reload'

const nextReply = `${e2eRoot}/next-reply.json`
const reply = (text: string, program?: string) => writeFile(nextReply, JSON.stringify({ text, program }))
test.afterEach(async () => { await rm(nextReply, { force: true }) })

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

const turn = (prompt: string, text: string, view?: string, id?: string) => [
  { role: 'user', content: prompt, timestamp: 1 },
  { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', timestamp: 2,
    ...(view && { interactiveReply: false, bangentView: { version: 2, program: view, id } }) },
]

async function withReply(page: Page, baseURL: string, prompt: string, text: string, view: string) {
  const api = (await ownerClient(page.context(), baseURL)).sessions
  const { id } = await api.create({ project: 'app' })
  await reply(text, view)
  await api.prompt(id, { text: prompt })
  await page.goto(`/s/${id}`)
  await expect(page.getByTestId('openui')).toBeVisible()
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
  await reply(answer, program)
  await input.fill(question)
  await send.click()
  await expect(page.getByTestId('user-message')).toHaveText(question)
  await expect(page.getByTestId('assistant-message')).toBeVisible()
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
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
  const preview = '上午时间：10:30'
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
  expect(prompts.map(request => request.text)).toEqual([question, draft, '@README.md 下午可以怎么安排？'])
  await expect(add).toBeDisabled()
  await expect(start).toHaveValue(changed)
  expect(prompts.at(-1)?.attachments).toBe(1)
  expect(hits).toEqual(['send POST /api/sessions/:session/prompt 10:30'])
  await test.info().attach('network', { body: JSON.stringify({ count, sentinel, syncAfterMs, requests, hits }, null, 2), contentType: 'application/json' })
})

test('an invalid view falls back to prose; an explicit source example and v1 keep their meanings', async ({ page, baseURL }) => {
  const api = (await ownerClient(page.context(), baseURL!)).sessions
  const { id } = await api.create({ project: 'app' })
  await page.route(`**/api/sessions/${id}?compact=1&openui=2&collections=1`, async route => {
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
  const attempts: Array<{ requestId: string; text: string; behavior: string }> = []
  await page.route(`**/sessions/${id}/prompt`, async route => {
    attempts.push(route.request().postDataJSON())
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
  const preview = '付款日期：18 日'
  await expect(page.getByTestId('composer').getByRole('status').filter({ hasText: '18 日' })).toHaveText(preview)
  await expect(page.getByTestId('assistant-text')).not.toContainText('15 日')
  expect(attempts).toEqual([])
  await page.screenshot({ path: test.info().outputPath('date.png') })
  await send.click()
  const pending = page.getByTestId('pending-message')
  await expect(pending).toContainText(preview)
  await expect(pending).toContainText('修改未被接受')
  await page.screenshot({ path: test.info().outputPath('refused.png') })
  await pending.getByRole('button', { name: '重试' }).click()
  await expect(pending).toHaveCount(0)
  await expect(page.getByTestId('user-message').last()).toHaveText(preview)
  expect(attempts[0].requestId).toBeTruthy()
  expect(attempts[0]).toMatchObject({ text: '', behavior: 'answerEdit', answerEdit: { changes: [{ name: 'date', value: '18 日' }] } })
  expect(attempts).toEqual([attempts[0], attempts[0]])
  await test.info().attach('retry', { body: JSON.stringify(attempts), contentType: 'application/json' })
})

test('an old v2 view is editable locally but cannot be submitted without a current version', async ({ page, baseURL }) => {
  const api = (await ownerClient(page.context(), baseURL!)).sessions
  const { id } = await api.create({ project: 'app' })
  await page.route(`**/api/sessions/${id}?compact=1&openui=2&collections=1`, async route => {
    const response = await route.fetch()
    const json = await response.json()
    json.view.messages = turn(question, answer, program)
    await route.fulfill({ response, json })
  })
  await page.goto(`/s/${id}`)
  await page.getByLabel('上午时间').fill('10:30')
  await expect(page.getByRole('button', { name: '将修改带入消息' })).toHaveCount(0)
  await expect(page.getByTestId('send-button')).toBeDisabled()
})

for (const touch of [false, true]) {
  test.describe(touch ? 'touch copy' : 'keyboard copy', () => {
    const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }
    test.use({ viewport, hasTouch: touch, isMobile: touch, locale: touch ? 'en-US' : 'zh-CN' })

    test('empty shelf codes wait quietly for an explicit copy and keep real errors recoverable', async ({ page, context, baseURL }) => {
      const code = `root = Col([aisle, shelf, bin, copy])
$aisle = ""
$shelf = ""
$bin = ""
aisle = Input($aisle, "区", "text")
shelf = Input($shelf, "架", "text")
bin = Input($bin, "格", "text")
copy = Button("复制库位", @CopyToClipboard($aisle + $shelf + $bin))`
      const { id } = await (await ownerClient(context, baseURL!)).sessions.create({ project: 'app' })
      await page.route(`**/api/sessions/${id}?compact=1&openui=2&collections=1`, async route => {
        const response = await route.fetch()
        const json = await response.json()
        json.view.messages = turn('帮我拼一条库位码', '依次填入区、架、格，再复制库位码。', code, 'location')
        const values = ['aisle', 'shelf', 'bin'].map(name => ({ name, value: '' }))
        json.view.currentAnswer = { id: 'location', revision: 'r1', program: code, values }
        await route.fulfill({ response, json })
      })
      const sent: Array<string> = []
      page.on('request', request => {
        if (/\/(?:answer|prompt)$/.test(request.url())) {sent.push(request.method())}
      })
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.goto(`/s/${id}`)
      const sheet = page.getByTestId('openui')
      const [aisle, shelf, bin] = ['区', '架', '格'].map(name => sheet.getByRole('textbox', { name }))
      const copy = sheet.getByRole('button', { name: '复制库位' })
      const stage = sheet.getByRole('button', { name: touch ? 'Add changes to message' : '将修改带入消息' })
      const warning = touch ? 'Check the input values.' : '请检查输入值。'
      const shot = (step: string) => capture(page, `shelf-${viewport.width}-${step}`)
      const read = () => page.evaluate(() => navigator.clipboard.readText())
      const press = () => touch ? copy.tap() : copy.press('Enter')
      await expect(copy).toBeDisabled()
      await expect(stage).toBeDisabled()
      await shot('empty')
      await expect(sheet).not.toContainText(warning)
      await page.evaluate(() => navigator.clipboard.writeText('unchanged'))
      await aisle.fill('data')
      await shelf.fill(':17')
      await bin.fill('B')
      await expect(copy).toBeDisabled()
      await expect(sheet).toContainText(warning)
      await shot('invalid')
      await aisle.fill('P')
      await expect(aisle).toBeFocused()
      await expect(copy).toBeEnabled()
      await expect(sheet).not.toContainText(warning)
      expect(await read()).toBe('unchanged')
      if (touch) {
        const box = await copy.boundingBox()
        expect(box?.height).toBeGreaterThanOrEqual(44)
        expect(box?.width).toBeGreaterThanOrEqual(44)
      } else {
        await bin.press('Tab')
        await expect(copy).toBeFocused()
      }
      await context.clearPermissions()
      await context.grantPermissions([])
      await press()
      const status = sheet.getByRole('status')
      await expect(status).toContainText('P:17B')
      await expect(status).toContainText(touch ? 'Copy failed.' : '复制失败')
      await shot('denied')
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      expect(await read()).toBe('unchanged')
      await press()
      await expect(status).toHaveText(touch ? 'Copied' : '已复制')
      expect(await read()).toBe('P:17B')
      await shot('copied')
      for (const input of [aisle, shelf, bin]) {await input.clear()}
      await expect(bin).toBeFocused()
      await expect(copy).toBeDisabled()
      await expect(stage).toBeDisabled()
      await expect(status).toHaveCount(0)
      await expect(sheet).not.toContainText(warning)
      await shot('cleared')
      expect(await read()).toBe('P:17B')
      expect(sent).toEqual([])
    })
  })
}

const trip = `root = Col([first, lunch, last])
$time = "09:00"
$meal = "吃面"
$plan = "游湖"
first = Input($time, "上午出发", "text")
lunch = Input($meal, "午餐", "text")
last = Input($plan, "下午", "text")`
const tripAnswer = '上午 09:00 出发，午餐吃面，下午游湖。'

test.describe('touch editing', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' })

  test('staging a change returns the button to its disabled appearance', async ({ page, baseURL }) => {
    await withReply(page, baseURL!, question, tripAnswer, trip)
    const add = page.getByRole('button', { name: '将修改带入消息' })
    const paint = () => add.evaluate(button => {
      const style = getComputedStyle(button)
      return { edge: style.borderColor, background: style.backgroundColor, ink: style.color, tap: style.getPropertyValue('-webkit-tap-highlight-color') }
    })
    await expect(add).toBeDisabled()
    const idle = await paint()
    await page.getByLabel('上午出发').fill('10:30')
    await expect(add).toBeEnabled()
    const ready = await paint()
    await add.tap()
    await expect(page.getByTestId('composer-input')).toBeFocused()
    await expect(add).toBeDisabled()
    expect(await paint()).toEqual(idle)
    expect(ready.edge).not.toBe(idle.edge)
    expect(ready.tap).toBe('rgba(0, 0, 0, 0)')
    await page.getByRole('button', { name: '移除修改', exact: true }).tap()
    await expect(add).toBeEnabled()
    expect(await paint()).toEqual(ready)
  })
})

for (const edit of [true, false]) {
  test(`a ${edit ? 'staged change' : 'follow-up'} stays visible between acceptance and transcript delivery`, async ({ page, baseURL }) => {
    const id = await withReply(page, baseURL!, question, tripAnswer, trip)
    const input = page.getByTestId('composer-input')
    const expected = edit ? '上午出发：10:30' : '还有其他选择吗？'
    const request = page.waitForRequest(`**/sessions/${id}/prompt`)
    const events = `**/sessions/${id}/events?compact=1&openui=2&collections=1`
    const opened = page.waitForRequest(events)
    const resume = Promise.withResolvers<void>()
    await page.route(events, async route => {
      const { requestId } = (await request).postDataJSON()
      if (edit) {await resume.promise; return route.abort()}
      const receipt = { type: 'bangent_prompt_taken', requestId, started: true }
      const body = [receipt, { type: 'agent_start' }].map(record => `data: ${JSON.stringify(record)}\n\n`).join('')
      await route.fulfill({ contentType: 'text/event-stream', body })
    }, { times: 1 })
    await page.reload()
    await opened
    await expect(page.getByLabel('上午出发')).toHaveValue('09:00')
    const snapshot = `**/sessions/${id}?compact=1&openui=2&collections=1`
    const refresh = edit && page.waitForRequest(snapshot)
    await page.route(snapshot, async route => { await resume.promise; await route.continue() }, { times: 1 })
    if (edit) {
      await page.getByLabel('上午出发').fill('10:30')
      await page.getByRole('button', { name: '将修改带入消息' }).click()
    } else {await input.fill(expected)}
    const sent = page.waitForResponse(`**/sessions/${id}/prompt`)
    await page.getByTestId('send-button').click()
    expect((await sent).ok()).toBe(true)
    if (edit) {await refresh}
    else {await expect(page.getByTestId('awaiting-response')).toBeVisible()}
    await input.fill('下一条草稿')
    const bubbles = page.getByTestId('message-list').locator('[data-turn]').filter({ hasText: expected })
    await page.screenshot({ path: test.info().outputPath('accepted.png') })
    expect(await bubbles.allTextContents()).toEqual([expected])
    await expect(page.getByTestId('turn-metrics')).toHaveCount(1)
    resume.resolve()
    await expect(page.getByTestId('user-message')).toHaveText([question, expected])
    await expect(page.getByTestId('pending-message')).toHaveCount(0)
    await expect(input).toHaveValue('下一条草稿')
  })
}

test('a staged change recorded before the HTTP response stays single through Stop', async ({ page, baseURL }) => {
  const id = await withReply(page, baseURL!, question, tripAnswer, trip)
  const release = Promise.withResolvers<void>()
  const requests: Array<string> = []
  await page.route(`**/sessions/${id}/prompt`, async route => {
    requests.push(route.request().postDataJSON().requestId)
    const response = await route.fetch()
    await release.promise
    await route.fulfill({ response })
  })
  const input = page.getByTestId('composer-input')
  const send = page.getByTestId('send-button')
  const stop = page.getByTestId('stop-button')
  const expected = '再想想 [[slow-start]]\n\n上午出发：10:30'
  await page.getByLabel('上午出发').fill('10:30')
  await page.getByRole('button', { name: '将修改带入消息' }).click()
  await input.fill('再想想 [[slow-start]]')
  await send.click()
  await expect(page.getByTestId('user-message')).toHaveText([question, expected])
  await expect(page.getByTestId('pending-message')).toHaveCount(0)
  await input.fill('下一条草稿')
  await expect(send).toBeDisabled()
  await stop.click()
  await expect(stop).toHaveCount(0)
  await expect(send).toBeDisabled()
  release.resolve()
  await expect(send).toBeEnabled()
  await expect(input).toHaveValue('下一条草稿')
  await expect(page.getByLabel('上午出发')).toHaveValue('10:30')
  await expect(page.getByTestId('user-message')).toHaveText([question, expected])
  expect(requests).toHaveLength(1)
})

test('a sent change survives immediate reopen; a question gives options and only explicit acceptance replaces the afternoon', async ({ page, baseURL }) => {
  const id = await withReply(page, baseURL!, question, tripAnswer, trip)
  const input = page.getByTestId('composer-input')
  const send = page.getByTestId('send-button')
  const add = page.getByRole('button', { name: '将修改带入消息' })
  const accept = page.getByRole('button', { name: '应用修改' })
  const undo = page.getByRole('button', { name: '撤销修改' })
  const snapshot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) })
  const morning = page.getByLabel('上午出发')
  const afternoon = page.getByLabel('下午', { exact: true })
  const check = async (value: string) => {
    await expect(afternoon).toHaveValue(value)
    await expect(morning).toHaveValue('10:30')
    await expect(page.getByLabel('午餐')).toHaveValue('吃面')
    await expect(add).toBeDisabled()
  }
  const writes: Array<string> = []
  const prompts: Array<string> = []
  page.on('request', request => {
    if (request.url().endsWith('/draft')) {writes.push(request.postDataJSON().draft)}
    if (request.url().endsWith('/prompt')) {prompts.push(request.postDataJSON().text)}
  })
  await morning.fill('10:30')
  await add.click()
  const text = '我们晚点出发'
  const synced = page.waitForResponse(response => response.url().endsWith('/draft'))
  await input.fill(text)
  await synced
  await snapshot('preview')
  await page.getByRole('button', { name: '移除修改', exact: true }).click()
  await expect(input).toHaveValue(text)
  await add.click()
  expect(prompts).toEqual([])
  expect(writes).toEqual([text])
  const sent = page.waitForResponse(response => response.url().endsWith(`/sessions/${id}/prompt`))
  await send.click()
  expect((await sent).ok()).toBe(true)
  await page.reload()
  await check('游湖')
  await expect(input).toHaveValue('')
  await expect(page.getByTestId('user-message').last()).toHaveText(`${text}\n\n上午出发：10:30`)
  await snapshot('immediate-reopen')
  await reply('下雨可以去茶室。')
  await input.fill('如果下午下雨呢？')
  await send.click()
  await expect(page.getByTestId('assistant-text').last()).toHaveText('下雨可以去茶室。')
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await expect(accept).toHaveCount(0)
  await check('游湖')
  await reply('建议下午改去茶室。', 'Replace("下午", "去茶室")')
  await input.fill('下午下雨，别改上午')
  await send.click()
  await expect(accept).toBeEnabled()
  await check('游湖')
  await expect(page.getByText('下午：去茶室', { exact: true })).toBeVisible()
  await input.fill('我的下一条草稿')
  await snapshot('proposal')
  await accept.click()
  await expect(undo).toBeEnabled()
  await check('去茶室')
  await expect(page.getByTestId('user-message').last()).toContainText('去茶室')
  await snapshot('applied')
  await undo.click()
  await expect(undo).toHaveCount(0)
  await check('游湖')
  await expect(page.getByTestId('user-message').last()).toContainText('游湖')
  await expect(input).toHaveValue('我的下一条草稿')
  expect(prompts).toEqual([text, '如果下午下雨呢？', '下午下雨，别改上午'])
  expect(writes).not.toContain('10:30')
  await snapshot('undone')
  await page.reload()
  await check('游湖')
  await expect(accept).toHaveCount(0)
})

test('a pending draft write finishes before the versioned prompt; no empty PUT races a newer draft', async ({ page, baseURL }) => {
  const id = await withReply(page, baseURL!, question, tripAnswer, trip)
  const api = (await ownerClient(page.context(), baseURL!)).sessions
  const release = Promise.withResolvers<void>()
  const writing = Promise.withResolvers<void>()
  const puts: Array<string> = []
  const input = page.getByTestId('composer-input')
  await page.route(`**/sessions/${id}/draft`, async route => {
    puts.push(route.request().postDataJSON().draft)
    const response = await route.fetch()
    writing.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  let sent = false
  page.on('request', request => {if (request.url().endsWith('/prompt')) {sent = true}})
  await page.getByLabel('上午出发').fill('10:30')
  await page.getByRole('button', { name: '将修改带入消息' }).click()
  await input.fill('已同步')
  await writing.promise
  await page.getByTestId('send-button').click()
  await expect(input).toHaveValue('')
  await api.saveDraft(id, '另一窗口的新草稿')
  expect(sent).toBe(false)
  release.resolve()
  await expect(page.getByTestId('user-message').last()).toContainText('10:30')
  await page.reload()
  await expect(input).toHaveValue('另一窗口的新草稿')
  expect(puts).toEqual(['已同步'])
})

test.describe('edits across updates', () => {
  test('a second local change survives the first commit but is not sent with it', async ({ page, baseURL }) => {
    const id = await withReply(page, baseURL!, question, tripAnswer, trip)
    const morning = page.getByLabel('上午出发')
    const add = page.getByRole('button', { name: '将修改带入消息' })
    const release = Promise.withResolvers<void>()
    const sent = page.waitForRequest(`**/sessions/${id}/prompt`)
    await page.route(`**/sessions/${id}/prompt`, async route => {
      await release.promise
      await route.continue()
    })
    const hits: Array<string> = []
    page.on('request', request => {
      const raw = `${request.url()} ${request.postData()} ${JSON.stringify(request.headers())}`
      if (/11(:|%3A)00/.test(raw)) {hits.push(request.method())}
    })
    await morning.fill('10:30')
    await add.click()
    await page.getByTestId('send-button').click()
    expect((await sent).postDataJSON().answerEdit.changes).toEqual([{ name: 'time', value: '10:30' }])
    await morning.fill('11:00')
    await page.screenshot({ path: test.info().outputPath('in-flight.png') })
    release.resolve()
    await expect(page.getByTestId('user-message')).toHaveText([question, '上午出发：10:30'])
    await expect(page.getByTestId('pending-message')).toHaveCount(0)
    await expect(page.getByTestId('stop-button')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('received.png') })
    await expect(morning).toHaveValue('11:00')
    await expect(add).toBeEnabled()
    await add.click()
    await expect(page.getByTestId('composer')).toContainText('上午出发：11:00')
    expect(hits).toEqual([])
  })

  test('accepting and undoing a proposal keep later changes to that same field local', async ({ page, baseURL }) => {
    const id = await withReply(page, baseURL!, question, tripAnswer, trip)
    await reply('建议下午改去茶室。', 'Replace("下午", "去茶室")')
    await page.getByTestId('composer-input').fill('下午下雨，别改上午')
    await page.getByTestId('send-button').click()
    const afternoon = page.getByLabel('下午', { exact: true })
    const undo = page.getByRole('button', { name: '撤销修改' })
    for (const [action, later] of [['应用修改', '看展'], ['撤销修改', '听戏']]) {
      const release = Promise.withResolvers<void>()
      const sent = page.waitForRequest(`**/sessions/${id}/answer`)
      await page.route(`**/sessions/${id}/answer`, async route => {
        await release.promise
        await route.continue()
      }, { times: 1 })
      await page.getByRole('button', { name: action }).click()
      await sent
      await afternoon.fill(later)
      release.resolve()
      if (action === '应用修改') {await expect(undo).toBeEnabled()}
      else {await expect(undo).toHaveCount(0)}
      await expect(afternoon).toHaveValue(later)
      await expect(page.getByRole('button', { name: '将修改带入消息' })).toBeEnabled()
    }
    await page.screenshot({ path: test.info().outputPath('after-undo.png') })
    await page.reload()
    await expect(afternoon).toHaveValue('游湖')
  })

  for (const changed of [false, true]) {
    test(`an idle reconnect rechecks a ${changed ? 'superseded' : 'current'} preview without an unread result`, async ({ page, baseURL }) => {
      const id = await withReply(page, baseURL!, question, tripAnswer, trip)
      const baseline = await watchReload(page, id, changed)
      const api = (await ownerClient(page.context(), baseURL!)).sessions
      const { session, view } = await api.get(id, { compact: true, openUI: 2 })
      expect(session.id).toBe(id)
      const visit = baseline(view.currentAnswer)
      if (view.resultId) {await api.acknowledgeResult(id, view.resultId)}
      const events = `**/sessions/${id}/events?compact=1&openui=2&collections=1`
      const closed = Promise.withResolvers<void>()
      const first = page.waitForRequest(events)
      await page.route(events, async route => {
        visit.hold(route.request())
        await closed.promise
        await route.fulfill({ contentType: 'text/event-stream', body: ': ping\n\n' })
      }, { times: 1 })
      const navigation = (await page.reload())?.request()
      const stream = await first
      await visit.verify(navigation, stream)
      const morning = page.getByLabel('上午出发')
      const send = page.getByTestId('send-button')
      await fields(page)
      await morning.fill('11:00')
      await fields(page, '11:00')
      await page.getByRole('button', { name: '将修改带入消息' }).click()
      await expect(send).toBeEnabled()
      await preview(page, '11:00')
      await visit.verify(navigation, stream)
      if (changed) {
        const other = await page.context().newPage()
        await other.goto(`/s/${id}`)
        await fields(other)
        await other.getByLabel('上午出发').fill('10:30')
        await fields(other, '10:30')
        await other.getByRole('button', { name: '将修改带入消息' }).click()
        await preview(other, '10:30')
        visit.beforeSend(other)
        await other.getByTestId('send-button').click()
        await visit.submitted(timeout => expect(other.getByTestId('user-message').last()).toHaveText('上午出发：10:30', { timeout }))
        await expect(other.getByTestId('stop-button')).toHaveCount(0)
        await other.close()
        await preview(page, '11:00')
        await visit.verify(navigation, stream)
      }
      const resumed = page.waitForRequest(events)
      closed.resolve()
      await expect(send).toBeDisabled()
      await visit.verify(navigation, stream, await resumed)
      if (changed) {
        await expect(page.getByText(/当前稿已更新/)).toBeVisible()
        await expect(send).toBeDisabled()
        await expect(morning).toHaveValue('11:00')
        await preview(page, '11:00')
        await page.screenshot({ path: test.info().outputPath('stale.png') })
        await page.getByRole('button', { name: '移除修改', exact: true }).click()
        await expect(page.getByRole('button', { name: '将修改带入消息' })).toBeEnabled()
        expect(await page.getByTestId('composer').getByRole('status').count()).toBe(0)
        await expect(page.getByTestId('user-message')).toHaveText([question, '上午出发：10:30'])
      } else {
        await page.screenshot({ path: test.info().outputPath('reconnected.png') })
        await checkCurrent(page)
        await expect(send).toBeEnabled()
        visit.beforeSend(page)
        await send.click()
        await visit.submitted(timeout => expect(page.getByTestId('user-message').last()).toHaveText('上午出发：11:00', { timeout }))
        await expect(page.getByRole('button', { name: '将修改带入消息' })).toBeDisabled()
      }
      await visit.done()
    })
  }
})

test.describe('draft ownership', () => {
  const original = '  九点出发  '
  const updated = '十点半出发'
  async function prepare(page: Page, baseURL: string) {
    const id = await withReply(page, baseURL, question, tripAnswer, trip)
    const input = page.getByTestId('composer-input')
    const saves: Array<string> = []
    page.on('request', request => {
      if (request.url().endsWith(`/sessions/${id}/draft`)) {saves.push(request.postDataJSON().draft)}
    })
    await page.getByLabel('上午出发').fill('10:30')
    await page.getByRole('button', { name: '将修改带入消息' }).click()
    const saved = page.waitForResponse(`**/sessions/${id}/draft`)
    await input.fill(original)
    expect((await saved).ok()).toBe(true)
    return { id, input, saves }
  }

  for (const [last, remote] of [[updated, ''], ['', ''], [updated, updated]]) {
    test(`on send of "${last}" consume only the confirmed draft, leaving "${remote}"`, async ({ page, baseURL }) => {
      const { id, input, saves } = await prepare(page, baseURL!)
      const api = (await ownerClient(page.context(), baseURL!)).sessions
      if (remote) {await api.saveDraft(id, remote)}
      const sent = page.waitForResponse(`**/sessions/${id}/prompt`)
      await input.fill(last)
      await page.getByTestId('send-button').click()
      const response = await sent
      expect(response.ok()).toBe(true)
      await page.reload()
      await expect(input).toBeEnabled()
      await expect(page.getByTestId('user-message').last()).toHaveText([last, '上午出发：10:30'].filter(Boolean).join('\n\n'))
      await page.screenshot({ path: test.info().outputPath('reopened.png') })
      await expect(input).toHaveValue(remote)
      expect(saves).toEqual([original])
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(original))
      expect(response.request().postDataJSON()).toMatchObject({ text: last, draftBase: Buffer.from(digest).toString('hex') })
    })
  }

  for (const later of ['', '下一次再聊']) {
    test(`retry after leaving and returning keeps only the later draft "${later}"`, async ({ page, baseURL }) => {
      const api = (await ownerClient(page.context(), baseURL!)).sessions
      const other = await api.create({ project: 'app' })
      const title = `暂存行程 ${other.id.slice(0, 8)}`
      await api.prompt(other.id, { text: title })
      const { id, input, saves } = await prepare(page, baseURL!)
      const pending = page.getByTestId('pending-message')
      const attempts: Array<{ requestId: string }> = []
      const release = Promise.withResolvers<void>()
      await page.route(`**/sessions/${id}/prompt`, async route => {
        attempts.push(route.request().postDataJSON())
        if (attempts.length === 1) {
          await route.fulfill({ status: 409, json: { error: { code: 'pi-refused', message: '请重试发送' } } })
        } else {
          await release.promise
          await route.continue()
        }
      })
      await page.getByTestId('send-button').click()
      await expect(pending).toContainText('修改未被接受')
      expect((await api.get(id)).draft).toBe(original)
      await page.locator('aside').getByTestId('session-row').filter({ hasText: title }).click()
      await expect(page).toHaveURL(`/s/${other.id}`)
      await expect(input).toBeEnabled()
      await page.goBack()
      await expect(input).toHaveValue(original)
      const retry = page.waitForRequest(`**/sessions/${id}/prompt`)
      await pending.getByRole('button', { name: '重试' }).click()
      await retry
      if (later) {
        await input.fill(later)
        await page.getByTestId('attach-input').setInputFiles({ name: '下一趟.txt', mimeType: 'text/plain', buffer: Buffer.from('路线') })
      }
      release.resolve()
      await expect(pending).toHaveCount(0)
      await expect(page.getByTestId('user-message')).toHaveText([question, `${original.trim()}\n\n上午出发：10:30`])
      expect(attempts[0].requestId).toBeTruthy()
      expect(attempts).toEqual([attempts[0], attempts[0]])
      await page.screenshot({ path: test.info().outputPath('retried.png') })
      await expect(input).toHaveValue(later)
      if (later) {await expect(page.getByTestId('attachment-name')).toHaveText('下一趟.txt')}
      else {await expect(page.getByTestId('send-button')).toBeDisabled()}
      expect(saves).not.toContain('')
    })
  }
})

test.describe('narrow touch layout', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' })

  test('changing and undoing an opening keeps the manually sent due date', async ({ page, baseURL }) => {
    const view = `root = Col([opening, body, due, end])
$name = "您好，"
$date = "15 日"
opening = Input($name, "开头", "text")
body = Text("上月服务款暂未收到，烦请于以下日期前安排付款。")
due = Input($date, "付款日期", "text")
end = Text("如已汇款，请忽略此邮件。谢谢！")`
    await withReply(page, baseURL!, '帮我写封催款邮件', '您好，请于 15 日前安排支付上月服务款。如已付款，请忽略。', view)
    const date = page.getByLabel('付款日期')
    const opening = page.getByLabel('开头')
    const send = page.getByTestId('send-button')
    const add = page.getByRole('button', { name: '将修改带入消息' })
    await date.fill('18 日')
    await add.tap()
    await send.tap()
    await expect(page.getByTestId('user-message').last()).toHaveText('付款日期：18 日')
    await expect(page.getByTestId('stop-button')).toHaveCount(0)
    await reply('开头可以改成这样。', 'Replace("开头", "王经理，您好！")')
    await page.getByTestId('composer-input').fill('只改开头，称呼王经理')
    await send.tap()
    const accept = page.getByRole('button', { name: '应用修改' })
    await expect(accept).toBeEnabled()
    await expect(opening).toHaveValue('您好，')
    await accept.tap()
    await expect(opening).toHaveValue('王经理，您好！')
    await expect(date).toHaveValue('18 日')
    await page.getByRole('button', { name: '撤销修改' }).tap()
    await expect(opening).toHaveValue('您好，')
    await expect(date).toHaveValue('18 日')
    await expect(add).toBeDisabled()
  })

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
    await expect(composer).not.toContainText('人数：3')
    await radios.getByRole('radio', { name: '手工拉面' }).tap()
    await expect(widget.locator('p')).toHaveText(['面粉 375 克', '抹油醒面后拉开'])
    await stage.tap()
    await expect(composer.getByRole('status').filter({ hasText: '人数：3' })).toHaveText('人数：3\n加量：true\n成型方式：手工拉面')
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
