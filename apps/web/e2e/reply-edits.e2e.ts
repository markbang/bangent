import { expect, test } from '@playwright/test'
import type { SessionSnapshot } from '@bangent/sdk'
import { ownerClient } from './owner-client'
import { budgetPrompt, budgetReply, discussionPrompt } from './openui-fixtures'

const question = '周六带爸妈逛杭州，少走路'
const answer = '上午 09:30 在湖滨码头坐船游西湖。午餐 12:00 在码头旁吃杭帮菜，下午打车回酒店休息。'
const program = `root = Col([heading, morning, cruise, lunch, rest])
$start = "09:30"
$meal = "12:00"
heading = Title("周六 · 西湖轻松游")
morning = Input($start, "上午时间", "text")
cruise = Text("到湖滨码头坐船游西湖，少走路。")
lunch = Input($meal, "午餐时间", "text")
rest = Text("在码头旁吃杭帮菜，下午打车回酒店休息。")`

const turn = (prompt: string, text: string, view?: string) => [
  { role: 'user', content: prompt, timestamp: 1 },
  { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', timestamp: 2,
    ...(view && { bangentView: { version: 2, program: view } }) },
]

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
    Object.assign(reply, { content: [{ type: 'text', text: answer }], bangentView: { version: 2, program } })
    await route.fulfill({ response, json })
  })
  stage = 'edit'
  await page.reload()
  await expect(start).toHaveValue('09:30')
  await expect(add).toBeDisabled()
  await expect(page.getByTestId('assistant-text')).not.toContainText(/09:30|root =/)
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
