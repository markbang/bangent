import { expect, test as base } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { e2eRoot } from './owner'
import { ownerClient } from './owner-client'

type Client = Awaited<ReturnType<typeof ownerClient>>
const test = base.extend<{ studio: { id: string; cwd: string; sessions: Client['sessions'] } }>({
  studio: async ({ page, baseURL }, run, info) => {
    const api = await ownerClient(page.context(), baseURL!)
    const project = await api.createProject({ name: 'Lantern' })
    try {
      await page.goto(`/?project=${project.id}`)
      await expect(page.getByTestId('project-picker')).toHaveText(project.name)
      await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
      await run({ id: project.id, cwd: project.path, sessions: api.sessions })
    } finally {
      const chat = /^\/s\/([0-9a-f-]{36})$/.exec(new URL(page.url()).pathname)?.[1]
      await page.close()
      if (chat && info.status !== 'passed') {
        const { session, view } = await api.sessions.get(chat)
        expect(session.project).toBe(project.id)
        for (const dialog of view.dialogs) {await api.sessions.answer(chat, dialog.id, { cancelled: true })}
        await expect.poll(async () => (await api.sessions.get(chat)).view.running).toBe(false)
      }
      await api.deleteProject(project.id)
    }
  },
})

async function fits(page: Page, step: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => {
    const root = document.documentElement
    return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth }
  })
  expect(scrollWidth, step).toBe(clientWidth)
}

async function touchBox(button: Locator) {
  await expect(button).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
  const box = (await button.boundingBox())!
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
  return box
}

const profiles = [{ locale: 'en-US', touch: false }, { locale: 'zh-CN', touch: true }]
for (const { locale, touch } of profiles) {
  const zh = locale === 'zh-CN'
  const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }
  const activate = async (button: Locator, tabs = 0) => {
    if (touch) {
      await touchBox(button)
      return button.tap()
    }
    const keyboard = button.page().keyboard
    for (let i = 0; i < tabs; i++) {await keyboard.press('Tab')}
    await expect(button).toBeFocused()
    await keyboard.press('Enter')
  }

  test.describe(`${locale} ${touch ? 'touch' : 'keyboard'}`, () => {
    test.use({ locale, viewport, hasTouch: touch, isMobile: touch, colorScheme: touch ? 'dark' : 'light' })

    test('start private defaults from a draft, revise, remove and refill the last slot', async ({ page, studio }) => {
      const title = zh ? '私聊偏好' : 'Private defaults'
      const trigger = page.getByRole('button', { name: title, exact: true })
      const dialog = page.getByRole('dialog', { name: title })
      const button = (name: string) => dialog.getByRole('button', { name, exact: true })
      const edit = (text: string) => button(`${zh ? '编辑' : 'Edit'} ${text}`)
      const add = button(zh ? '新增偏好' : 'Add preference')
      const save = button(zh ? '保存' : 'Save')
      const cancel = button(zh ? '取消' : 'Cancel')
      const newName = zh ? '新偏好' : 'New preference'
      const editName = zh ? '编辑偏好' : 'Edit preference'
      const field = dialog.getByRole('textbox', { name: newName, exact: true })
      const editor = dialog.getByRole('textbox', { name: editName, exact: true })
      const original = dialog.locator('blockquote')
      const status = dialog.getByRole('status')
      const rows = dialog.getByRole('listitem')
      const composer = page.getByTestId('composer-input')
      const draft = zh ? '请写一份书展志愿者的集合通知。' : 'Draft the meeting notice for book fair volunteers.'
      const first = zh ? '周报先写风险' : 'Lead weekly updates with risks.'
      const second = zh ? '时间用 24 小时制' : 'Use a 24-hour clock.'
      const revised = zh ? '时间同时注明时区' : 'Include the time zone.'
      const submit = () => touch ? activate(save) : page.keyboard.press('Enter')
      const addLast = async (text: string) => {
        await activate(add, 3) // From the last Edit, tab through Remove and Close.
        await expect(field).toBeFocused()
        await field.fill(text)
        await submit()
        await expect(edit(text)).toBeFocused()
      }
      let writes = 0
      const removeLast = async (text: string, previous: string, step: string) => {
        const before = writes
        const remove = button(`${zh ? '移除' : 'Remove'} ${text}`)
        const label = zh ? '确认移除' : 'Confirm removal'
        const confirm = button(label)
        const origin = (await remove.boundingBox())!
        await activate(remove, 1)
        await expect(original).toHaveText(text)
        await expect(cancel).toBeFocused()
        await expect(dialog.getByRole('button')).toHaveText([label, zh ? '取消' : 'Cancel'])
        const left = await touchBox(confirm)
        const right = await touchBox(cancel)
        expect(left.x + left.width).toBeLessThan(Math.min(right.x, origin.x))
        expect(left.y).toBe(right.y)
        await fits(page, step)
        if (!touch) {
          await page.keyboard.press('Shift+Tab')
          await expect(confirm).toBeFocused()
          await page.keyboard.press('Tab')
          await expect(cancel).toBeFocused()
        }
        if (!touch && step === 'D4-confirm') {await page.keyboard.press('Escape')} else {await activate(cancel)}
        await expect(remove).toBeFocused()
        expect(writes).toBe(before)
        await activate(remove)
        await expect(cancel).toBeFocused()
        if (!touch) {await page.keyboard.press('Shift+Tab')}
        await activate(confirm)
        await expect(status).toContainText(zh ? '偏好已移除。' : 'Preference removed.')
        expect(writes).toBe(before + 1)
        await expect(edit(text)).toHaveCount(0)
        await expect(edit(previous)).toBeFocused()
      }
      const interruptSave = async (input: Locator, value: string, before: number) => {
        const box = await touchBox(save)
        const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        const resting = await save.evaluate(button => getComputedStyle(button).backgroundColor)
        const finger = await page.context().newCDPSession(page)
        const contact = await save.evaluateHandle(button => {
          const events: Array<string> = []
          const stop = new AbortController()
          for (const type of ['pointerdown', 'pointercancel', 'pointerup', 'click'] as const) {
            button.addEventListener(type, event => {
              if (!event.isTrusted) {return}
              events.push('pointerType' in event ? `${event.pointerType}:${event.type}` : event.type)
            }, { passive: true, signal: stop.signal })
          }
          const ink = getComputedStyle(button).getPropertyValue('--bangent-color-ink-hover').trim().slice(1)
          const channels = ink.length === 3 ? ink.split('').map(digit => digit + digit) : ink.match(/../g)!
          const pressed = `rgb(${channels.map(hex => Number.parseInt(hex, 16)).join(', ')})`
          return { button, events, pressed, stop }
        })
        const read = () => save.evaluate((node, { button, events }) => ({ same: node === button, events }), contact)
        await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] })
        await expect(save).not.toHaveCSS('background-color', resting)
        await expect(save).toHaveCSS('background-color', await contact.evaluate(state => state.pressed))
        expect(await read()).toEqual({ same: true, events: ['touch:pointerdown'] })
        await expect(input).toBeFocused()
        expect(writes).toBe(before)
        await finger.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
        await finger.detach()
        await expect(save).toHaveCSS('background-color', resting)
        expect(await read()).toEqual({ same: true, events: ['touch:pointerdown', 'touch:pointercancel'] })
        await contact.evaluate(({ stop }) => stop.abort())
        await contact.dispose()
        await expect(input).toHaveValue(value)
        await expect(input).toBeEditable()
        await expect(input).toBeFocused()
        await expect(save).toBeEnabled()
        expect(writes).toBe(before)
      }

      page.on('request', r => {
        if (r.method() === 'PATCH' && new URL(r.url()).pathname.endsWith('/project-defaults')) {writes++}
      })
      await composer.fill(draft)
      const entry = page.getByRole('button', { name: zh ? '记忆与偏好' : 'Memory & preferences', exact: true })
      if (!touch) {await page.keyboard.press('Shift+Tab')}
      await activate(entry)
      await activate(trigger)
      await expect(dialog).toContainText(studio.id)
      await expect(dialog).toContainText(zh ? '还没有已确认的偏好。' : 'No confirmed preferences yet.')
      await expect(add).toBeFocused()
      await fits(page, 'D0-empty')
      await activate(add)
      await expect(field).toBeFocused()
      await expect(dialog.locator('label')).toHaveText(newName)
      await expect(original).toHaveCount(0)
      await field.fill(second)
      if (touch) {await activate(cancel)} else {await page.keyboard.press('Escape')}
      await expect(add).toBeFocused()
      await activate(add)
      await expect(field).toHaveValue('')
      await expect(field).toBeFocused()
      await field.fill(first)
      await fits(page, 'D1-enter')
      if (touch) {await interruptSave(field, first, 0)}
      expect(writes).toBe(0)
      await submit()
      await expect(status).toContainText(zh ? '偏好已新增。' : 'Preference added.')
      expect(writes).toBe(1)
      await expect(edit(first)).toBeFocused()
      await expect(rows).toHaveCount(1)
      await fits(page, 'D1-saved')

      await activate(add, 3)
      await expect(field).toBeFocused()
      await field.fill(first)
      await submit()
      await expect(dialog.getByRole('alert')).toHaveText(zh ? '这条偏好已保存，无需重复添加。' : 'This preference is already saved.')
      await expect(field).toBeFocused()
      await field.fill(second)
      await fits(page, 'D2-add')
      await submit()
      await expect(edit(second)).toBeFocused()
      await expect(rows).toHaveCount(2)
      await fits(page, 'D2-list')
      await activate(edit(second))
      await expect(editor).toBeFocused()
      await expect(dialog.locator('label')).toHaveText(editName)
      await expect(editor).toHaveValue(second)
      await expect(save).toBeDisabled()
      await editor.fill('')
      await expect(original).toHaveText(second)
      await editor.fill(revised)
      await expect(editor).toHaveValue(revised)
      await expect(original).toBeVisible()
      await expect(save).toBeEnabled()
      await fits(page, 'D2-edit')
      if (touch) {await interruptSave(editor, revised, 2)}
      await expect(original).toHaveText(second)
      expect(writes).toBe(2)
      await submit()
      await expect(rows.last()).toContainText(revised)
      expect(writes).toBe(3)
      await expect(status).toContainText(zh ? '偏好已更新。' : 'Preference updated.')
      await expect(edit(revised)).toBeFocused()
      await expect(edit(second)).toHaveCount(0)
      await removeLast(revised, first, 'D3-confirm')
      await expect(rows).toHaveCount(1)
      await fits(page, 'D3-removed')

      const extra = zh ? ['附上交通路线', '写明入口', '标注集合点', '列出物资', '区分早晚班', '注明签到人', '列出雨天方案', '附上值班表'] :
        ['Include directions.', 'Name the entrance.', 'Give a meeting point.', 'List supplies.', 'Separate shifts.', 'Name the lead.', 'Include a rain plan.', 'Attach the rota.']
      for (const text of [...extra, second]) {await addLast(text)}
      const limit = zh ? '已达 10 条上限，请修改或移除现有偏好。' : 'Limit reached: 10 preferences. Edit or remove one.'
      const checkLimit = async (text: string) => {
        if (!touch) {await page.setViewportSize({ width: 768, height: viewport.height })}
        const target = edit(text)
        await expect(target).toBeFocused()
        await expect(target).toBeInViewport({ ratio: 1 })
        await expect(status).toBeInViewport({ ratio: 1 })
        const edges = await target.evaluate(control => {
          let area = control.parentElement
          while (area && getComputedStyle(area).overflowY !== 'auto') {area = area.parentElement}
          if (!area) {throw new Error('No scrolling list')}
          const style = getComputedStyle(area)
          const { top, bottom } = area.getBoundingClientRect()
          const box = control.getBoundingClientRect()
          return { top, bottom, scrollable: area.scrollHeight > area.clientHeight,
            fits: document.documentElement.scrollWidth === document.documentElement.clientWidth,
            lines: [style.borderTopWidth, style.borderBottomWidth], gap: Math.min(box.top - top, bottom - box.bottom) }
        })
        expect(edges.lines).toEqual(['1px', '1px'])
        expect(edges.gap).toBeGreaterThanOrEqual(4)
        if (touch) {expect(edges.scrollable).toBe(true)}
        expect(edges.bottom).toBeLessThan((await status.boundingBox())!.y)
        const heading = (await dialog.getByRole('heading', { name: title, exact: true }).boundingBox())!
        expect(edges.top).toBeGreaterThan(heading.y + heading.height)
        expect(edges.fits).toBe(true)
        if (!touch) {await page.setViewportSize(viewport)}
      }
      await expect(status).toContainText(limit)
      await expect(rows).toHaveCount(10)
      await expect(add).toHaveCount(0)
      await fits(page, 'D4-full')
      await checkLimit(second)
      await removeLast(second, extra.at(-1)!, 'D4-confirm')
      await expect(rows).toHaveCount(9)
      await expect(status).not.toContainText(limit)
      await addLast(revised)
      await expect(status).toContainText(limit)
      await fits(page, 'D4-refilled')
      if (touch) {await activate(button(zh ? '关闭' : 'Close'))} else {await page.keyboard.press('Escape')}
      await expect(trigger).toBeFocused()
      if (touch) {await activate(page.getByRole('button', { name: '关闭', exact: true }))} else {await page.keyboard.press('Escape')}
      await expect(entry).toBeFocused()
      await expect(composer).toHaveValue(draft)
      await fits(page, 'D4-draft')
      await activate(entry)
      await activate(trigger)
      await expect(edit(first)).toBeFocused()
      await expect(edit(revised)).toBeVisible()
      await expect(rows).toHaveCount(10)
      await expect(status).toHaveText(limit)
      await fits(page, 'D4-reopened')
      await checkLimit(first)
    })

    for (const name of ['project_default', 'follow_up'] as const) {
      test(`${name} confirms the actual request in its language when the tool omits language`, async ({ page, studio }) => {
        const preference = name === 'project_default'
        const trace = preference ? (zh ? '私聊偏好' : 'Private default') : (zh ? '跟进安排' : 'Follow-up')
        const checkTrace = async () => {
          const summary = page.getByTestId('tool-summary')
          await expect(summary).toBeVisible()
          await expect(summary).toHaveAttribute('aria-expanded', 'false')
          await expect(summary).toHaveText(new RegExp(`^${trace}( · (\\d+ms|\\d+\\.\\ds))?$`))
          await expect(page.getByTestId('tool-group')).not.toContainText(name)
        }
        const prompt = preference ? (zh ? '以后通知先写风险。' : 'Always put risks first in future notices.') :
          (zh ? '每天上海时间 18:20 把项目日报发到这里。' : 'Send the project digest here daily at 18:20 Shanghai time.')
        const title = preference ? (zh ? '今后在这个项目里沿用？' : 'Use by default in this project?') : (zh ? '在此对话提醒？' : 'Schedule in this chat?')
        const message = preference ? `${studio.id} · ${zh ? '仅限私有对话' : 'Private chats only'}\n\n${prompt}` :
          `${zh ? '有新回复时，将同项目其他私聊的标题和摘录保存到此对话' : 'Save titles and excerpts here when other private project chats have new replies'} · 18:20 Asia/Shanghai`
        const toolCall = { name, arguments: preference ? { action: 'add', text: prompt } : { action: 'digest', daily: '18:20', timeZone: 'Asia/Shanghai' } }
        const next = join(e2eRoot, 'next-reply.json')
        const input = page.getByTestId('composer-input')
        await input.fill(prompt)
        writeFileSync(next, JSON.stringify({ cwd: studio.cwd, prompt, toolCall }), { flag: 'wx' })
        try {
          if (touch) {await activate(page.getByTestId('send-button'))} else {await input.press('Enter')}
          await expect(page).toHaveURL(/\/s\/[0-9a-f-]{36}$/)
          const id = new URL(page.url()).pathname.slice(3)
          const yes = page.getByTestId('ask-yes')
          await expect(yes).toHaveText(zh ? '是' : 'Yes')
          const no = page.getByTestId('ask-no')
          await expect(no).toHaveText(zh ? '否' : 'No')
          if (touch) {await touchBox(no)}
          await expect(page.getByTestId('user-message')).toHaveText(prompt)
          expect(existsSync(next)).toBe(false)
          const { view } = await studio.sessions.get(id)
          const user = view.messages.filter(m => m.role === 'user').at(-1)?.content
          expect(typeof user === 'string' ? user : user?.map(part => part.type === 'text' ? part.text : '').join('')).toBe(prompt)
          const calls = view.messages.flatMap(m => m.role === 'assistant' ? m.content.filter(part => part.type === 'toolCall') : [])
          expect(calls.map(call => ({ name: call.name, arguments: call.arguments }))).toEqual([toolCall])
          expect(Object.hasOwn(calls[0].arguments, 'language')).toBe(false)
          expect(view.dialogs).toMatchObject([{ method: 'confirm', title, message }])
          await checkTrace()
          await expect(page.getByTestId('ask-question')).toHaveText(title)
          expect(await page.getByTestId('ask-detail').textContent()).toBe(message)
          await fits(page, preference ? 'L1-preference' : 'L2-digest')
          await activate(yes)
          await expect(page.getByTestId('ask')).toHaveCount(0)
          await expect(page.getByTestId('assistant-text').last()).toContainText(preference ? 'Saved project default.' : 'Scheduled ')
          await expect.poll(async () => (await studio.sessions.get(id)).view.running).toBe(false)
          await checkTrace()
          await expect(page.getByTestId('user-message')).toHaveText(prompt)
          if (preference) {
            expect(await studio.sessions.projectDefaults(id, studio.id)).toMatchObject({ defaults: [{ text: prompt }] })
          } else {
            const { items } = await studio.sessions.followUps(id)
            expect(items).toMatchObject([{ kind: 'digest', daily: '18:20', timeZone: 'Asia/Shanghai', paused: false }])
            const plan = items[0]
            expect(await studio.sessions.changeFollowUp(id, { id: plan.id, version: plan.version, action: 'cancel' })).toEqual({ items: [] })
          }
        } finally {rmSync(next, { force: true })}
      })
    }
  })
}
