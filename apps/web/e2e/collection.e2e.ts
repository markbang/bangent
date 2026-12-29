import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { rm, writeFile } from 'node:fs/promises'
import { e2eRoot } from './owner'
import { ownerClient } from './owner-client'
import { budgetPrompt, budgetReply } from './openui-fixtures'

const next = `${e2eRoot}/next-reply.json`
const program = 'root = Col([rows])\n$items = []\nrows = Collection($items, "材料")'
const text = '也可以每行发一种材料，我会按材质归类。'
const question = '我会逐件录入手工课材料，之后请按材质归类。'
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })

test.use({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } })
test.afterEach(async () => { await rm(next, { force: true }) })

async function start(page: Page, view = program, body = text) {
  await page.goto('/')
  await expect(page.getByTestId('empty-state')).toBeVisible()
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  await writeFile(next, JSON.stringify({ text: body, program: view }))
  await expect(async () => {
    await page.getByTestId('composer-input').fill(question)
    await expect(page.getByTestId('send-button')).toBeEnabled({ timeout: 500 })
  }).toPass()
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('user-message')).toHaveText(question)
  await expect(page.getByTestId('turn-metrics')).toBeVisible()
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  return new URL(page.url()).pathname.split('/').at(-1)!
}

test('a superseded collection stays readable without an unavailable warning, including after reload', async ({ page }) => {
  await start(page)
  await expect(page.getByLabel('材料第 1 项')).toBeVisible()
  await writeFile(next, JSON.stringify({ text: '也可以逐行回复乐器名称。', program: program.replace('材料', '乐器') }))
  await page.getByTestId('composer-input').fill('换到音乐课，等我录入乐器再归类。')
  await page.getByTestId('send-button').click()
  const verify = async () => {
    await expect(page.getByLabel('乐器第 1 项')).toBeEditable()
    await expect(page.getByTestId('openui')).toHaveCount(1)
    await expect(page.getByTestId('assistant-text').first()).toHaveText(text)
  }
  await verify()
  await page.reload()
  await verify()
  await shot(page, 'superseded')
})

test('during split delivery only the readable answer appears until the actual edit target arrives', async ({ page, baseURL }) => {
  const api = (await ownerClient(page.context(), baseURL!)).sessions
  const { id } = await api.create({ project: 'app' })
  const snapshots: Array<string> = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === `/api/sessions/${id}`) {snapshots.push(request.method())}
  })
  await page.addInitScript(session => {
    const browser: Window = window
    const send = browser.fetch.bind(browser)
    browser.fetch = async (input, init) => {
      const response = await send(input, init)
      if (!response.body || new URL(response.url).pathname !== `/api/sessions/${session}/events`) {return response}
      const resume = new Promise<void>(resolve => {window.addEventListener('deliver-answer', () => resolve(), { once: true })})
      let buffer = ''
      const split = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, string>({
        async transform(chunk, controller) {
          buffer += chunk
          for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
            const frame = buffer.slice(0, end + 2)
            buffer = buffer.slice(end + 2)
            if (frame.includes('"type":"bangent_answer"')) {
              document.documentElement.dataset.target = 'held'
              await resume
            }
            controller.enqueue(frame)
          }
        },
      })).pipeThrough(new TextEncoderStream())
      return new Response(split, { status: response.status, headers: response.headers })
    }
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="message-list"]')?.textContent?.includes('填写区不可用')) {
        document.documentElement.dataset.warned = 'yes'
      }
    }).observe(document, { childList: true, characterData: true, subtree: true })
  }, id)
  const stream = page.waitForRequest(`**/sessions/${id}/events?compact=1&openui=2&collections=1`)
  await page.goto(`/s/${id}`)
  await stream
  // Warm the renderer without setting a v2 target, so lazy loading cannot mask the gap.
  await writeFile(next, JSON.stringify({ text: budgetReply, legacy: true }))
  await api.prompt(id, { text: budgetPrompt })
  await expect(page.getByLabel('人数')).toBeEnabled()
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await writeFile(next, JSON.stringify({ text, program }))
  await api.prompt(id, { text: question })
  await expect(page.locator('html')).toHaveAttribute('data-target', 'held')
  const reply = page.getByTestId('assistant-text').last()
  await expect(reply).toContainText(text)
  await expect(reply.getByTestId('openui')).toHaveCount(0)
  await shot(page, 'pending-target')
  await expect(reply).toHaveText(text)
  await page.evaluate(() => window.dispatchEvent(new Event('deliver-answer')))
  await page.getByLabel('材料第 1 项').fill('丝带')
  await expect(page.getByRole('button', { name: '将修改带入消息' })).toBeEnabled()
  await shot(page, 'active-target')
  await expect(page.locator('html')).not.toHaveAttribute('data-warned', 'yes')
  expect(snapshots).toEqual(['GET'])
})

test('confirmed rows match the preview while a later, still composing blank row keeps focus', async ({ page }) => {
  const id = await start(page)
  const group = page.getByRole('group', { name: '材料' })
  const fields = group.getByRole('textbox')
  const checks = group.getByRole('checkbox')
  const stage = page.getByRole('button', { name: '将修改带入消息' })
  const add = group.getByRole('button', { name: '添加一项' })
  const send = page.getByTestId('send-button')
  for (const [i, value] of ['  布带  ', '布带', '   ', '羊毛'].entries()) {
    if (i) {await add.click()}
    await fields.last().fill(value)
    if (i === 1) {await checks.last().click()}
    if (i === 2) {
      await expect(checks.last()).toBeDisabled()
      await expect(checks.last()).not.toBeChecked()
    }
  }
  await stage.click()
  await send.click()
  await expect(page.getByTestId('user-message').last()).toHaveText('材料：\n☐ 布带\n☑ 布带\n☐ 羊毛')
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await shot(page, 'committed')
  await expect(fields).toHaveCount(3)
  await expect(fields.first()).toHaveValue('布带')
  await expect(checks.nth(1)).toBeChecked()
  await expect(fields.last()).toHaveValue('羊毛')
  await expect(checks.last()).not.toBeChecked()
  const resume = Promise.withResolvers<void>()
  await page.route(`**/sessions/${id}/prompt`, async route => { await resume.promise; await route.continue() }, { times: 1 })
  await fields.last().fill('棉线')
  await stage.click()
  const sent = page.waitForRequest(`**/sessions/${id}/prompt`)
  await send.click()
  await sent
  await add.click()
  await fields.last().fill('  ')
  await fields.last().dispatchEvent('compositionstart')
  resume.resolve()
  await expect(page.getByTestId('user-message').last()).toContainText('☐ 棉线')
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await expect(fields).toHaveCount(4)
  await expect(fields.last()).toBeFocused()
  await expect(fields.last()).toHaveValue('  ')
  await fields.last().dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await fields.last().dispatchEvent('compositionend')
  await fields.last().fill('丝线')
  await expect(stage).toBeEnabled()
  await shot(page, 'continued')
})

test('blank collection keeps ordered duplicates, not blank or removed rows, across delivery and reopen', async ({ page }) => {
  const id = await start(page)
  const group = page.getByRole('group', { name: '材料' })
  const fields = group.getByRole('textbox')
  const checks = group.getByRole('checkbox')
  const stage = page.getByRole('button', { name: '将修改带入消息' })
  const remove = page.getByRole('button', { name: '移除修改', exact: true })
  const input = page.getByTestId('composer-input')
  const send = page.getByTestId('send-button')
  const prompts: Array<unknown> = []
  const leaks: Array<string> = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.endsWith('/prompt')) {prompts.push(request.postDataJSON())}
    const data = `${decodeURI(url.href)} ${request.postData() ?? ''} ${JSON.stringify(request.headers())}`
    if (/未发废料|下一批|白卡纸|尼龙绳/.test(data)) {leaks.push(url.pathname)}
  })
  await expect(fields).toHaveCount(1)
  await expect(fields.first()).toHaveValue('')
  await expect(fields.first()).not.toBeFocused()
  await expect(checks.first()).not.toBeChecked()
  await expect(stage).toBeDisabled()
  await shot(page, 'blank')
  await fields.first().fill('  白卡纸  ')
  await fields.first().dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await fields.first().dispatchEvent('keydown', { key: 'Enter', keyCode: 229 })
  await expect(fields).toHaveCount(1)
  await fields.first().press('Enter')
  await expect(fields.nth(1)).toBeFocused()
  await fields.nth(1).fill('未发废料')
  await expect(group.getByRole('checkbox', { name: '勾选第 2 项', exact: true })).toHaveAccessibleDescription('材料：未发废料')
  await fields.nth(1).press('Enter')
  await fields.nth(2).fill('白卡纸')
  await checks.nth(2).press('Space')
  await group.getByRole('button', { name: '删除第 2 项' }).click()
  await expect(fields.nth(1)).toBeFocused()
  await expect(checks.nth(1)).toBeChecked()
  await expect(checks.nth(1)).toHaveAccessibleDescription('材料：白卡纸')
  await expect(group.getByRole('status')).toContainText('已删除第 2 项，可撤销')
  await group.getByRole('button', { name: '撤销' }).click()
  await expect(group.getByRole('status')).toContainText('已恢复第 2 项')
  await expect(fields.nth(1)).toBeFocused()
  await expect(fields.nth(1)).toHaveValue('未发废料')
  await group.getByRole('button', { name: '删除第 2 项' }).click()
  await group.getByRole('button', { name: '添加一项' }).click()
  await fields.last().fill('待确认')
  await checks.last().click()
  await expect(checks.last()).toBeChecked()
  await fields.last().fill('   ')
  await expect(checks.last()).not.toBeChecked()
  await expect(checks.last()).toBeDisabled()
  await stage.click()
  await expect(input).toBeFocused()
  await expect(page.getByTestId('composer').getByRole('status')).toHaveText('材料：\n☐ 白卡纸\n☑ 白卡纸')
  await expect(page.getByTestId('send-button')).toBeEnabled()
  await group.getByRole('button', { name: '删除第 3 项' }).click()
  await expect(remove).toHaveCount(0)
  await expect(send).toBeDisabled()
  await group.getByRole('button', { name: '撤销' }).click()
  await stage.click()
  const saved = page.waitForResponse(`**/sessions/${id}/draft`)
  await input.fill('按材质排序')
  expect((await saved).request().postDataJSON()).toMatchObject({ draft: '按材质排序' })
  await remove.click()
  await expect(input).toHaveValue('按材质排序')
  await stage.click()
  await checks.nth(1).click()
  await expect(remove).toHaveCount(0)
  await checks.nth(1).click()
  await stage.click()
  await fields.last().fill('尼龙绳')
  await expect(remove).toHaveCount(0)
  await expect(checks.last()).not.toBeChecked()
  await checks.last().click()
  await expect(checks.last()).toBeChecked()
  await checks.last().click()
  await stage.click()
  const preview = '材料：\n☐ 白卡纸\n☑ 白卡纸\n☐ 尼龙绳'
  await expect(page.getByTestId('composer').getByRole('status')).toHaveText(preview)
  await shot(page, 'preview')
  expect(leaks).toEqual([])
  expect(prompts).toEqual([])
  const release = Promise.withResolvers<void>()
  await page.route(`**/sessions/${id}/prompt`, async route => { await release.promise; await route.continue() }, { times: 1 })
  const sent = page.waitForRequest(`**/sessions/${id}/prompt`)
  await send.click()
  await sent
  await fields.first().fill('下一批')
  release.resolve()
  await expect(page.getByTestId('user-message')).toHaveText([question, `按材质排序\n\n${preview}`])
  await expect(page.getByTestId('assistant-text').last()).toContainText(preview)
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await expect(fields.first()).toHaveValue('下一批')
  await expect(stage).toBeEnabled()
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toMatchObject({ behavior: 'answerEdit', text: '按材质排序' })
  expect(prompts[0]).toHaveProperty('answerEdit.changes', [{ name: 'items', value: [
    { text: '白卡纸', checked: false }, { text: '白卡纸', checked: true }, { text: '尼龙绳', checked: false },
  ] }])
  await page.reload()
  await expect(fields).toHaveCount(3)
  await expect(fields.first()).toHaveValue('白卡纸')
  await expect(checks.first()).not.toBeChecked()
  await expect(checks.nth(1)).toBeChecked()
  await expect(fields.last()).toHaveValue('尼龙绳')
  await expect(stage).toBeDisabled()
  await shot(page, 'reopened')
  expect(leaks).toEqual([`/api/sessions/${id}/prompt`])
  await test.info().attach('submission', { body: JSON.stringify({ prompts, leaks }), contentType: 'application/json' })
})

for (const touch of [false, true]) {
  test.describe(`long entries on ${touch ? 'touch' : 'desktop'}`, () => {
    test.use({ viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: touch, isMobile: touch, locale: 'en-US' })
    test('one wrapping item remains readable on input, review, confirmation and reopen', async ({ page }) => {
      await start(page, program.replace('材料', 'Print samples'))
      const group = page.getByRole('group', { name: 'Print samples' })
      const field = group.getByRole('textbox').first()
      const check = group.getByRole('checkbox').first()
      const add = group.getByRole('button', { name: 'Add item' })
      const stage = page.getByRole('button', { name: 'Add changes to message' })
      const item = 'Indigo proof B28, printed on handmade cotton paper, a second impression for the north gallery. Check against the first test strip.'
      const preview = `Print samples:\n☑ ${item}`
      const name = touch ? 'phone' : 'desktop'
      await expect(field).toHaveValue('')
      const compact = (await field.boundingBox())!.height
      const remove = group.getByRole('button', { name: 'Remove item 1' })
      const readable = async () => {
        await expect(field).toHaveValue(item)
        // Following the reply can scroll the thread between separate locator calls.
        const boxes = await field.or(check).or(remove).evaluateAll(nodes => nodes.map(node => {
          const { y, height } = node.getBoundingClientRect()
          return { y, height, editor: node.matches('textarea') }
        }))
        const editors = boxes.filter(entry => entry.editor)
        expect(editors).toHaveLength(1)
        const [box] = editors
        expect(box.height).toBeGreaterThan(compact)
        const controls = boxes.filter(entry => !entry.editor)
        expect(controls).toHaveLength(2)
        for (const target of controls) {
          expect(target.height).toBeGreaterThan(0)
          expect(Math.abs(target.y + target.height / 2 - (box.y + compact / 2))).toBeLessThan(1)
        }
        expect(await field.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      }
      await field.fill(item)
      await readable()
      await shot(page, `${name}-long-edit`)
      if (touch) {
        await check.tap()
        await add.tap()
        const second = group.getByRole('textbox').last()
        await expect(second).toBeFocused()
        await second.fill('temporary')
        const transparent = 'rgba(0, 0, 0, 0)'
        expect(await add.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(transparent)
        await expect(add).toHaveCSS('-webkit-tap-highlight-color', transparent)
        await expect(check).toHaveCSS('-webkit-tap-highlight-color', transparent)
        await shot(page, 'phone-after-add')
        await second.fill('  ')
      } else {
        const idle = await add.evaluate(el => getComputedStyle(el).backgroundColor)
        await add.hover()
        expect(await add.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(idle)
        await field.press('Shift+Tab')
        await expect(check).toBeFocused()
        await expect(check).toHaveCSS('outline-style', 'solid')
        await check.press('Space')
      }
      await expect(check).toBeChecked()
      await stage.click()
      await expect(page.getByTestId('composer').getByRole('status')).toHaveText(preview)
      await readable()
      await shot(page, `${name}-long-review`)
      await page.getByTestId('send-button').click()
      await expect(page.getByTestId('user-message').last()).toHaveText(preview)
      await expect(group.getByRole('textbox')).toHaveCount(1)
      await readable()
      await shot(page, `${name}-long-sent`)
      await page.reload()
      await readable()
      await expect(check).toBeChecked()
      await shot(page, `${name}-long-reopened`)
      await field.fill('Blue\nproof')
      await expect(field).toHaveValue('Blue proof')
      expect((await field.boundingBox())!.height).toBe(compact)
      await field.press('Enter')
      await expect(group.getByRole('textbox')).toHaveCount(2)
      await expect(group.getByRole('textbox').last()).toBeFocused()
    })
  })
}

test.describe('touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark', locale: 'en-US' })
  test('a full list keeps the last input, preview and send reachable', async ({ page }) => {
    await start(page)
    const group = page.getByRole('group', { name: '材料' })
    const add = group.getByRole('button', { name: 'Add item' })
    const fields = group.getByRole('textbox')
    for (let i = 1; i <= 24; i++) {
      if (i > 1) {await add.tap()}
      await fields.last().fill(`${i}. ${'A'.repeat(96)}`)
    }
    await expect(fields).toHaveCount(24)
    await expect(fields.last()).toBeInViewport()
    await expect(add).toHaveCount(0)
    await expect(group.getByRole('status')).toHaveText('Up to 24 items')
    await page.getByRole('button', { name: 'Add changes to message' }).tap()
    const preview = page.getByTestId('composer').getByRole('status')
    await expect(preview).toContainText(`24. ${'A'.repeat(96)}`)
    await expect(page.getByTestId('send-button')).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await shot(page, 'touch-full')
  })

  test('invalid input stays editable, a refused send retains the snapshot and clearing is explicit', async ({ page }) => {
    const id = await start(page)
    const group = page.getByRole('group', { name: '材料' })
    const field = group.getByRole('textbox').first()
    const check = group.getByRole('checkbox').first()
    const add = group.getByRole('button', { name: 'Add item' })
    const remove = group.getByRole('button', { name: 'Remove item 1' })
    const stage = page.getByRole('button', { name: 'Add changes to message' })
    const send = page.getByTestId('send-button')
    await expect(field).toHaveValue('')
    for (const target of [field, check, add, remove, stage]) {
      const box = await target.boundingBox()
      expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44)
    }
    await shot(page, 'touch-blank')
    await field.fill('印'.repeat(161))
    await field.blur()
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(stage).toBeDisabled()
    await field.fill('棉线')
    await check.tap()
    await expect(check).toBeChecked()
    await add.tap()
    const second = group.getByRole('textbox').nth(1)
    await expect(second).toBeFocused()
    await second.fill('https://example.test')
    await second.blur()
    await expect(second).toHaveAttribute('aria-invalid', 'true')
    await expect(stage).toBeDisabled()
    await second.fill(' ')
    const empty = group.getByRole('checkbox').last()
    await expect(empty).toBeDisabled()
    const target = (await empty.boundingBox())!
    await page.touchscreen.tap(target.x + target.width / 2, target.y + target.height / 2)
    await expect(empty).not.toBeChecked()
    await stage.tap()
    await expect(page.getByTestId('composer-input')).toBeFocused()
    await expect(page.getByTestId('composer').getByRole('status')).toHaveText('材料：\n☑ 棉线')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await shot(page, 'touch-review')
    const attempts: Array<unknown> = []
    await page.route(`**/sessions/${id}/prompt`, async route => {
      attempts.push(route.request().postDataJSON())
      if (attempts.length === 1) {await route.fulfill({ status: 400, json: { error: { code: 'invalid-body', message: 'Unknown mode' } } })}
      else {await route.continue()}
    })
    await send.tap()
    const pending = page.getByTestId('pending-message')
    await expect(pending).toContainText('☑ 棉线')
    await expect(field).toHaveValue('棉线')
    await pending.getByRole('button', { name: 'Retry' }).tap()
    await expect(page.getByTestId('user-message').last()).toHaveText('材料：\n☑ 棉线')
    expect(attempts).toEqual([attempts[0], attempts[0]])
    await expect(group.getByRole('textbox')).toHaveCount(1)
    await shot(page, 'touch-committed')
    await page.reload()
    await expect(field).toHaveValue('棉线')
    await remove.tap()
    await expect(field).toHaveValue('')
    await expect(field).toBeFocused()
    await stage.tap()
    await expect(page.getByTestId('composer').getByRole('status')).toHaveText('材料（0）')
    await send.tap()
    await expect(page.getByTestId('user-message').last()).toHaveText('材料（0）')
    await expect(check).not.toBeChecked()
    await field.fill('棉花')
    await expect(stage).toBeEnabled()
    await page.reload()
    await expect(field).toHaveValue('')
    await expect(stage).toBeDisabled()
  })
})

test('collection edits never become drafts or follow a session switch', async ({ page, baseURL }) => {
  const api = (await ownerClient(page.context(), baseURL!)).sessions
  const other = await api.create({ project: 'app' })
  const title = `音乐课 ${other.id.slice(0, 8)}`
  await api.prompt(other.id, { text: title })
  const id = await start(page)
  const input = page.getByTestId('composer-input')
  const field = page.getByLabel('材料第 1 项')
  const hidden = `废布-${crypto.randomUUID()}`
  const leaks: Array<string> = []
  page.context().on('request', request => {
    const data = `${request.url()} ${request.postData() ?? ''} ${JSON.stringify(request.headers())}`
    if (data.includes(hidden) || data.includes(encodeURIComponent(hidden))) {leaks.push(request.method())}
  })
  await field.fill(hidden)
  await page.getByRole('button', { name: '将修改带入消息' }).click()
  const save = page.waitForResponse(`**/sessions/${id}/draft`)
  await input.fill('原有草稿')
  await save
  await page.locator('aside').getByTestId('session-row').filter({ hasText: title }).click()
  await expect(page).toHaveURL(`/s/${other.id}`)
  await expect(input).toHaveValue('')
  await expect(page.getByRole('button', { name: '移除修改' })).toHaveCount(0)
  await page.goBack()
  await expect(field).toHaveValue('')
  await expect(input).toHaveValue('原有草稿')
  expect((await api.get(id)).draft).toBe('原有草稿')
  expect(leaks).toEqual([])
})

test('a missing answer body gives one localized alternative and no editor', async ({ page }) => {
  await start(page, program, '')
  await expect(page.getByTestId('assistant-text')).toHaveText('填写区不可用，可以直接回复文字。')
  await expect(page.getByTestId('reply-note')).toHaveCount(0)
  await expect(page.getByTestId('openui')).toHaveCount(0)
})

for (const fault of ['invalid', 'renderer', 'no target']) {
  test(`collection failure (${fault}) retains readable prose with a text alternative`, async ({ page }) => {
    if (fault === 'renderer') {await page.route('**/openui-view-*.js', route => route.abort())}
    const id = await start(page, fault === 'invalid' ? program.replace('[]', '[1]') : program)
    if (fault === 'no target') {
      await expect(page.getByTestId('openui')).toBeVisible()
      await page.route(`**/sessions/${id}?compact=1&openui=2&collections=1`, async route => {
        const response = await route.fetch()
        const json = await response.json()
        delete json.view.currentAnswer
        await route.fulfill({ response, json })
      })
    }
    const verify = async () => {
      const list = page.getByTestId('message-list')
      await expect(list).toContainText(text)
      await expect(list).toContainText('填写区不可用，可以直接回复文字。')
      await expect(list).not.toContainText(/\$items|Collection\(|⟪/)
      await expect(list.getByTestId('openui')).toHaveCount(0)
    }
    if (fault !== 'no target') {await verify()}
    await page.reload()
    await verify()
    await shot(page, `fallback-${fault}`)
  })
}
