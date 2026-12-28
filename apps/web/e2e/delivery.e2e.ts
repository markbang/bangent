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
const preview = '展品：\n☐ 白釉盏\n☑ 铜车马'

type Fixture = { delivery: typeof view | { kind: 'source'; text: string } } | { text: string }

const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) })
const clean = (page: Page) => expect(page.locator('html')).not.toHaveAttribute('data-exposed', 'yes')

test.afterEach(async () => { await rm(next, { force: true }) })

for (const touch of [false, true]) {
  test.describe(`reply delivery on ${touch ? 'touch' : 'desktop'}`, () => {
    test.use({ locale: 'zh-CN', hasTouch: touch, isMobile: touch, viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 } })
    const press = (target: Locator) => touch ? target.tap() : target.click()

    async function ask(page: Page, fixture: Fixture, prompt = question, allowEditor = false) {
      await page.addInitScript(({ code, editor }) => {
        new MutationObserver(() => {
          const list = document.querySelector('[data-testid="message-list"]')
          const text = list?.textContent ?? ''
          if (list?.querySelector('[data-testid="tool-group"]') || /bangent_reply|\[\[delivery\]\]|⟪|已经显示/.test(text) ||
            (!editor && list?.querySelector('[data-testid="openui"]')) ||
            (!code && /root =|\$works|Collection\(|```/.test(text))) {document.documentElement.dataset.exposed = 'yes'}
        }).observe(document, { subtree: true, childList: true, characterData: true })
      }, { code: 'text' in fixture || fixture.delivery.kind === 'source', editor: allowEditor })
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
      await ask(page, { delivery: view }, question, true)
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

    for (const source of [true, false]) {
      test(`${source ? 'requested source' : 'an unmarked example'} stays complete and never authorizes an editor`, async ({ page }) => {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
        await ask(page, source ? { delivery: { kind: 'source', text: example } } : { text: example },
          source ? '给我展品录入控件的完整源码，不要运行。' : question)
        const verify = async () => {
          await expect(page.getByTestId('turn-metrics')).toBeVisible()
          await expect(page.getByTestId('assistant-text')).toContainText('空白集合的源码示例：')
          const code = page.getByTestId('code-block').locator('code')
          await expect(code).toBeVisible()
          expect(await code.textContent()).toBe(program)
          await expect(page.getByTestId('openui')).toHaveCount(0)
          await clean(page)
        }
        await verify()
        await shot(page, source ? 'source' : 'unmarked')
        await page.reload()
        await verify()
        await page.evaluate(() => navigator.clipboard.writeText('before copy'))
        await press(page.getByTestId('code-copy'))
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(program)
      })
    }
  })
}
