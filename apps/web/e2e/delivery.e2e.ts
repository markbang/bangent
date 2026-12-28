import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { rm, writeFile } from 'node:fs/promises'
import { e2eRoot } from './owner'
import { ownerClient } from './owner-client'

const next = `${e2eRoot}/next-reply.json`
const question = '准备布展时我会陆续录入展品，最后请按年代排列。'
const program = 'root = Col([catalog])\n$works = []\ncatalog = Collection($works, "展品")'
const view = { kind: 'view', text: '可以逐行回复展品名称，并注明哪些已核对。', program }
const example = `空白集合的源码示例：\n\n\`\`\`text\n${program}\n\`\`\``
const ordinary = 'const catalog = new Map()'
const fallback = '清单未显示，可直接逐行输入。'
const sourceQuestion = '给我展品录入控件的完整源码，不要运行。'
const preview = '展品：\n☐ 白釉盏\n☑ 铜车马'

type Fixture = { delivery: typeof view | { kind: 'source'; text: string } } | { text: string }

const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) })
const clean = (page: Page) => expect(page.locator('html')).not.toHaveAttribute('data-exposed', 'yes')

test.afterEach(async () => { await rm(next, { force: true }) })

for (const touch of [false, true]) {
  test.describe(`reply delivery on ${touch ? 'touch' : 'desktop'}`, () => {
    test.use({ locale: 'zh-CN', hasTouch: touch, isMobile: touch, viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 } })
    const press = (target: Locator) => touch ? target.tap() : target.click()

    async function ask(page: Page, fixture: Fixture, prompt = question, allow: 'editor' | 'code' | 'neither' = 'neither') {
      await page.addInitScript(mode => {
        new MutationObserver(() => {
          const list = document.querySelector('[data-testid="message-list"]')
          const text = list?.textContent ?? ''
          if (list?.querySelector('[data-testid="tool-group"]') || /bangent_reply|\[\[delivery\]\]|⟪|已经显示/.test(text) ||
            (mode !== 'editor' && list?.querySelector('[data-testid="openui"]')) ||
            (mode !== 'code' && (list?.querySelector('[data-testid="code-block"], [data-testid="code-copy"]') ||
              (!document.documentElement.dataset.inspecting && /空白集合|root =|\$works|Collection\(|```/.test(text))))) {document.documentElement.dataset.exposed = 'yes'}
        }).observe(document, { subtree: true, childList: true, characterData: true })
      }, allow)
      await page.goto('/')
      await expect(page.getByTestId('empty-state')).toBeVisible()
      await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
      await writeFile(next, JSON.stringify({ ...fixture, stream: true }))
      await page.getByTestId('composer-input').fill(prompt)
      await press(page.getByTestId('send-button'))
      await expect(page.getByTestId('user-message')).toHaveText(prompt)
    }

    test('a first reply offers an empty list, sends only the reviewed values once and reopens them', async ({ page }) => {
      const prompts: Array<unknown> = []
      const sent: Array<string> = []
      page.context().on('request', request => {
        const path = new URL(request.url()).pathname
        if (path.endsWith('/prompt')) {prompts.push(request.postDataJSON())}
        const data = `${request.url()} ${request.postData() ?? ''} ${JSON.stringify(request.headers())}`
        if (['白釉盏', '铜车马'].some(value => data.includes(value) || data.includes(encodeURIComponent(value)))) {sent.push(path)}
      })
      await ask(page, { delivery: view }, question, 'editor')
      const group = page.getByRole('group', { name: '展品' })
      const fields = group.getByRole('textbox')
      const checks = group.getByRole('checkbox')
      const stage = page.getByRole('button', { name: '将修改带入消息' })
      await expect(page.getByTestId('awaiting-response')).toBeVisible()
      await expect(page.getByTestId('openui')).toHaveCount(0)
      await shot(page, 'waiting')
      await expect(fields).toHaveCount(1)
      await expect(fields.first()).toHaveValue('')
      await expect(checks.first()).not.toBeChecked()
      await expect(stage).toBeDisabled()
      await expect(page.getByTestId('stop-button')).toHaveCount(0)
      await shot(page, 'blank')
      await fields.first().fill('白釉盏')
      await press(group.getByRole('button', { name: '添加一项' }))
      await expect(fields.nth(1)).toBeFocused()
      await fields.nth(1).fill('铜车马')
      await press(checks.nth(1))
      await expect(checks.nth(1)).toBeChecked()
      await shot(page, 'entered')
      await press(stage)
      await expect(page.getByTestId('composer-input')).toBeFocused()
      await expect(page.getByTestId('composer').getByRole('status')).toHaveText(preview)
      await shot(page, 'review')
      expect(sent).toEqual([])
      expect(prompts).toHaveLength(1)
      await press(page.getByTestId('send-button'))
      await expect(page.getByTestId('user-message')).toHaveText([question, preview])
      await expect(page.getByTestId('assistant-text').last()).toContainText(preview)
      await expect(page.getByTestId('stop-button')).toHaveCount(0)
      await shot(page, 'sent')
      await clean(page)
      await page.reload()
      await expect(page.getByTestId('user-message')).toHaveText([question, preview])
      await expect(fields).toHaveCount(2)
      await expect(fields.first()).toHaveValue('白釉盏')
      await expect(fields.last()).toHaveValue('铜车马')
      await expect(checks.first()).not.toBeChecked()
      await expect(checks.last()).toBeChecked()
      await expect(stage).toBeDisabled()
      await clean(page)
      await shot(page, 'reopened')
      expect(prompts).toHaveLength(2)
      expect(prompts[1]).toMatchObject({ behavior: 'answerEdit', answerEdit: { changes: [{ name: 'works', value: [
        { text: '白釉盏', checked: false }, { text: '铜车马', checked: true },
      ] }] } })
      expect(sent).toEqual([`/api/sessions/${new URL(page.url()).pathname.split('/').at(-1)}/prompt`])
    })

    for (const stop of [false, true]) {
      test(`${stop ? 'stopping a partial' : 'a malformed'} delivery never claims success or exposes an editor`, async ({ page, baseURL }) => {
        const api = (await ownerClient(page.context(), baseURL!)).sessions
        await ask(page, { delivery: stop ? view : { ...view, program: program.replace('[]', '[1]'), text: '已经显示展品输入框。' } })
        if (stop) {
          const id = new URL(page.url()).pathname.split('/').at(-1)!
          await expect.poll(async () => (await api.get(id)).view.streaming?.role).toBe('assistant')
          await press(page.getByTestId('stop-button'))
        }
        const verify = async () => {
          await expect(page.getByTestId('message-list')).toContainText(stop ? '已停止。' : '填写区不可用，可以直接回复文字。')
          await expect(page.getByTestId('stop-button')).toHaveCount(0)
          await expect(page.getByTestId('openui')).toHaveCount(0)
          await clean(page)
        }
        await verify()
        await shot(page, stop ? 'stopped' : 'unavailable')
        await page.reload()
        await verify()
      })
    }

    test('an unmarked collection stays private until requested and copies the entire original literally', async ({ page }) => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      const reads: Array<unknown> = []
      page.on('request', request => {
        if (request.url().endsWith('/original-reply')) {reads.push([request.method(), request.postDataJSON()])}
      })
      await ask(page, { text: example })
      const reply = page.getByTestId('assistant-message')
      const show = reply.getByRole('button', { name: '查看原文' })
      const copy = reply.getByRole('button', { name: '复制原文' })
      const original = reply.locator('pre')
      const hidden = async () => {
        await expect(page.getByTestId('assistant-text')).toHaveText(fallback)
        await expect(show).toHaveAttribute('aria-expanded', 'false')
        await expect(original).toHaveCount(0)
        await expect(copy).toHaveCount(0)
        await expect(page.getByTestId('reply-note')).toHaveCount(0)
        await expect(page.getByTestId('openui')).toHaveCount(0)
        await clean(page)
      }
      await hidden()
      expect(reads).toHaveLength(0)
      await shot(page, 'unmarked')
      await page.evaluate(() => { document.documentElement.dataset.inspecting = 'yes' })
      await press(show)
      await expect(original).toBeVisible()
      expect(await original.textContent()).toBe(example)
      await expect(original.locator('*')).toHaveCount(0)
      await expect(page.getByTestId('assistant-text')).toHaveText(fallback)
      expect(reads).toEqual([['POST', { originalReplyId: expect.any(String) }]])
      await shot(page, 'original')
      await page.evaluate(() => navigator.clipboard.writeText('before copy'))
      await press(copy)
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(example)
      await press(reply.getByRole('button', { name: '收起原文' }))
      await hidden()
      if (!touch) {await expect(show).toBeFocused()}
      await press(show)
      await expect(original).toBeVisible()
      await clean(page)
      await page.reload()
      await hidden()
      expect(reads).toHaveLength(2)
    })

    test('failed and cancelled reads cannot reveal an unmarked reply, even after leaving the chat', async ({ page }) => {
      await ask(page, { text: example }, sourceQuestion)
      const reply = page.getByTestId('assistant-message')
      const show = reply.getByRole('button', { name: '查看原文' })
      await expect(page.getByTestId('assistant-text')).toHaveText(fallback)
      await page.route('**/original-reply', route => route.fulfill({ status: 404, json: {} }), { times: 1 })
      await press(show)
      await expect(reply.getByRole('status')).toHaveText('无法查看原文，请重试。')
      for (const leave of [false, true]) {
        await page.evaluate(() => {
          const browser: Window = window
          const send = browser.fetch.bind(browser)
          const root = document.documentElement
          delete root.dataset.held
          delete root.dataset.aborted
          browser.fetch = async (input, init) => {
            const response = await send(input, init)
            if (!response.url.endsWith('/original-reply')) {return response}
            browser.fetch = send
            const delayed = new Response(await response.arrayBuffer(), response)
            init?.signal?.addEventListener('abort', () => { root.dataset.aborted = 'yes' })
            root.dataset.held = 'yes'
            await new Promise<void>(resolve => {window.addEventListener('release-original', () => resolve(), { once: true })})
            return delayed
          }
        })
        await press(show)
        await expect(page.locator('html')).toHaveAttribute('data-held', 'yes')
        if (leave) {
          if (touch) {await press(page.getByTestId('sessions-trigger'))}
          await press(page.getByTestId('new-chat'))
          await expect(page.getByTestId('empty-state')).toBeVisible()
        } else {await press(reply.getByRole('button', { name: '取消' }))}
        await expect(page.locator('html')).toHaveAttribute('data-aborted', 'yes')
        await page.evaluate(() => window.dispatchEvent(new Event('release-original')))
        if (leave) {await page.goBack()}
        await expect(show).toBeVisible()
        await expect(page.getByTestId('assistant-text')).toHaveText(fallback)
        await expect(reply.locator('pre')).toHaveCount(0)
        await clean(page)
      }
    })

    test('stopping a printed collection leaves no code frame, copy action or original to retrieve', async ({ page, baseURL }) => {
      const api = (await ownerClient(page.context(), baseURL!)).sessions
      await ask(page, { text: example })
      const id = new URL(page.url()).pathname.split('/').at(-1)!
      await expect.poll(async () => (await api.get(id)).view.streaming?.role).toBe('assistant')
      await press(page.getByTestId('stop-button'))
      const stopped = async () => {
        await expect(page.getByTestId('message-list')).toContainText('已停止。')
        await expect(page.getByRole('button', { name: '查看原文' })).toHaveCount(0)
        await clean(page)
      }
      await stopped()
      await page.reload()
      await stopped()
    })

    for (const source of [true, false]) {
      test(`${source ? 'requested source' : 'an ordinary example'} stays complete and never authorizes an editor`, async ({ page }) => {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
        const expected = source ? program : ordinary
        await ask(page, source ? { delivery: { kind: 'source', text: example } } : { text: example.replace(program, ordinary) },
          source ? sourceQuestion : question, 'code')
        const verify = async () => {
          await expect(page.getByTestId('turn-metrics')).toBeVisible()
          await expect(page.getByTestId('assistant-text')).toContainText('空白集合的源码示例：')
          const code = page.getByTestId('code-block').locator('code')
          await expect(code).toBeVisible()
          expect(await code.textContent()).toBe(expected)
          await expect(page.getByRole('button', { name: '查看原文' })).toHaveCount(0)
          await expect(page.getByTestId('openui')).toHaveCount(0)
          await clean(page)
        }
        await verify()
        await shot(page, source ? 'source' : 'ordinary')
        await page.reload()
        await verify()
        await page.evaluate(() => navigator.clipboard.writeText('before copy'))
        await press(page.getByTestId('code-copy'))
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected)
      })
    }
  })
}
