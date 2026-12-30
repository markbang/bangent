import type { Client } from '@bangent/sdk'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { globSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { e2eRoot, ownerState } from './owner'
import { ownerClient } from './owner-client'

async function prepare(api: Client, zh: boolean, touch: boolean) {
  const { sessions } = api
  const { id: project } = await api.createProject({ name: zh ? '书展志愿服务' : 'Book fair volunteers' })
  async function source(title: string, fact: string) {
    const { id } = await sessions.create({ project })
    await sessions.rename(id, title)
    const text = `[[decision: Decision: ${fact}]]`
    await sessions.prompt(id, { text })
    await expect.poll(async () => (await sessions.get(id)).view.resultId).toBeTruthy()
    const original = async () => {
      const { session, view } = await sessions.get(id)
      return { session, messages: view.messages }
    }
    const before = await original()
    expect(before.session).toMatchObject({ id, title, project })
    expect(before.session.archived || before.session.shared).toBeFalsy()
    const label = title === 'Untitled' ? (zh ? '未命名对话' : 'Untitled chat') : title
    return { id, label, text, fact, href: `/s/${id}`, original, before }
  }
  // The server omits the reserved title from memory; renaming to an empty string would restore the auto-title.
  const visit = touch ? 'Untitled' : zh ? '书展志愿者 · 场地踏勘' : 'Volunteer site visit'
  const rota = touch ? (zh ? '书展志愿者 · 早班排班确认：周六开馆前志愿者签到、服务台交接和各入口引导人员到岗安排'
    : 'BookFairVolunteerMorningShiftRotaAndWelcomeDeskHandoverSchedule') : zh ? '书展志愿者 · 早班排班确认' : 'Morning shift rota'
  const venue = await source(visit, zh ? '书展签到地点：榆叶北廊' : 'Book fair check-in venue: Alder Arcade')
  const time = await source(rota, zh ? '书展签到时间：08:35' : 'Book fair check-in time: 09:20')

  // Keep the normal idle timer. The agent processes settled chats in order, one extraction at a time.
  await expect.poll(() => {
    const files = globSync(`${e2eRoot}/project-memory/scopes/*/rollout_summaries/*.md`)
    const second = files.find(file => readFileSync(file, 'utf8').startsWith(`thread_id: ${time.id}\n`))
    return second ? readFileSync(join(dirname(second), '../memory_summary.md'), 'utf8') : ''
  }, { timeout: 120_000, message: `Awaiting both sources in ${project}` }).toContain(venue.fact)
  return { project, zh, touch, venue, time }
}

async function review(page: Page, api: Client, { project, zh, touch, venue, time }: Awaited<ReturnType<typeof prepare>>) {
  const button = (name: string, root: Page | Locator = page) => root.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const close = button(zh ? '关闭' : 'Close', dialog)
  const save = button(zh ? '保存' : 'Save', dialog)
  const trigger = button(zh ? '项目记忆' : 'Project memory')
  const workbench = `/?project=${encodeURIComponent(project)}`
  const activate = async (target: Locator) => {
    await expect(target).toBeVisible()
    await expect(target).toBeEnabled()
    if (!touch) {return target.press('Enter')}
    await expect(target).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
    const { width, height } = (await target.boundingBox())!
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44)
    await target.tap()
  }
  const fit = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  const preference = zh ? '通知请以“早班简报”开头。' : 'Start notices with “Morning notes”.'
  const handoff = zh ? '现场请携带蓝色胸牌。' : 'Bring the amber badge.'
  await page.goto(workbench)
  await expect(page.getByTestId('project-picker')).toHaveText(project)
  await activate(button(zh ? '私聊偏好' : 'Private defaults'))
  await activate(button(zh ? '新增偏好' : 'Add preference', dialog))
  await dialog.getByRole('textbox').fill(preference)
  await activate(save)
  await expect(dialog.getByRole('status')).toHaveText(zh ? '偏好已新增。' : 'Preference added.')
  await activate(close)
  const brief = button(zh ? '项目交接' : 'Project brief')
  await activate(brief)
  await dialog.getByRole('textbox').fill(handoff)
  await activate(save)
  await expect(brief).toBeFocused()

  const question = zh ? '书展签到地点和时间是什么？按惯例写一条通知，附上携带物品；不清楚的写待定。'
    : 'What are the book fair check-in venue and time? Write our usual notice with what to bring. Mark unknowns TBD.'
  const chats = new Set([venue.id, time.id])
  async function ask(answer: string) {
    await page.goto(workbench)
    await expect(page.getByTestId('project-picker')).toHaveText(project)
    await page.getByTestId('composer-input').fill(question)
    await activate(page.getByTestId('send-button'))
    await expect(page).toHaveURL(/\/s\/[^/]+$/)
    await expect(page.getByTestId('user-message')).toHaveText([question])
    await expect(page.getByTestId('assistant-text')).toHaveText([answer])
    await expect(page.getByTestId('stop-button')).toHaveCount(0)
    const id = new URL(page.url()).pathname.split('/').at(-1)!
    expect(chats.has(id)).toBe(false)
    chats.add(id)
    const { session } = await api.sessions.get(id)
    expect(session.project).toBe(project)
    expect(session.archived || session.shared).toBeFalsy()
    await fit()
    await activate(trigger)
  }
  const section = (name: string) => dialog.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) })
  const summary = section(zh ? '摘要' : 'Summary')
  const pending = section(zh ? '待整合' : 'Awaiting consolidation')
  const matches = section(zh ? '匹配摘录' : 'Matching excerpts')
  const row = (group: Locator, source: typeof venue) => group.getByRole('listitem').filter({ hasText: source.fact })
  const forget = (group: Locator, source: typeof venue) => button(zh ? `遗忘来源「${source.label}」` : `Forget source: ${source.label}`, row(group, source))
  const clear = button(zh ? '清空记忆' : 'Clear memory', dialog)
  const cancel = button(zh ? '取消' : 'Cancel', dialog)
  const confirmForget = zh ? '确认遗忘' : 'Forget this source'
  async function excerpt(group: Locator, source: typeof venue) {
    const item = row(group, source)
    const link = item.getByRole('link', { name: source.label, exact: true })
    const action = forget(group, source)
    await expect(link).toHaveAttribute('href', source.href)
    await expect(link).toHaveText(source.label)
    await expect(item.getByRole('button')).toHaveCount(1)
    await expect(action).toBeEnabled()
    await expect(action).toHaveText(zh ? '遗忘来源' : 'Forget source')
    const heading = await group.getByRole('heading').innerText()
    await expect(action).toHaveAccessibleDescription(`${heading} Decision: ${source.fact}`)
    const title = (await link.boundingBox())!
    const target = (await action.boundingBox())!
    const all = (await clear.boundingBox())!
    expect(all.x + all.width).toBeLessThan(target.x)
    expect(title.x + title.width).toBeLessThan(target.x)
    if (touch) {
      expect(Math.min(title.width, title.height, target.width, target.height)).toBeGreaterThanOrEqual(44)
      const lines = await action.evaluate(node => {
        const text = document.createRange()
        text.selectNodeContents(node)
        return text.getClientRects().length
      })
      expect(lines).toBe(1)
    }
  }
  async function retained() {
    await excerpt(pending, time)
    await excerpt(matches, time)
    await expect(dialog.getByRole('button')).toHaveCount(4)
    await expect(dialog.getByRole('link')).toHaveCount(2)
    await expect(dialog).not.toContainText(venue.label)
    await expect(dialog).not.toContainText(venue.fact)
    await expect(summary).toHaveCount(0)
    await fit()
  }
  const writes: Array<unknown> = []
  page.on('request', request => {
    if (request.method() !== 'POST' || !request.url().endsWith('/memory-check')) {return}
    const { change, commit } = request.postDataJSON()
    if (change) {writes.push(change)}
    if (commit) {writes.push('commit')}
  })
  async function checkReview(label: string, target: string) {
    await expect(cancel).toBeFocused()
    await expect(dialog.getByRole('button')).toHaveCount(2)
    await expect(dialog).toContainText(target)
    await expect(dialog).toContainText(zh ? '此操作无法撤销。' : 'This can’t be undone.')
    if (label === confirmForget) {
      await expect(dialog).toContainText(zh ? '遗忘这段对话贡献的全部自动记忆？' : 'Forget all automatic memory from this chat?')
    } else {
      await expect(dialog).toContainText(zh ? `清空「${project}」的全部自动记忆，包括这里未展示的记忆？`
        : `Clear all automatic memory in ${project}, including memory not shown here?`)
    }
    const danger = (await button(label, dialog).boundingBox())!
    expect(danger.x + danger.width).toBeLessThan((await cancel.boundingBox())!.x)
    await fit()
  }
  async function confirm(action: Locator, label: string, target: string, result: string) {
    const submit = button(label, dialog)
    const count = writes.length
    await activate(action)
    await checkReview(label, target)
    if (touch) {
      await submit.scrollIntoViewIfNeeded()
      const box = (await submit.boundingBox())!
      const finger = await page.context().newCDPSession(page)
      const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      const idle = await submit.evaluate(el => getComputedStyle(el).backgroundColor)
      await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] })
      await expect(submit).not.toHaveCSS('background-color', idle)
      await finger.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
      await finger.detach()
      await expect(submit).toHaveCSS('background-color', idle)
      await expect(submit).toBeEnabled()
      await activate(cancel)
    } else {
      await page.keyboard.press('Shift+Tab')
      await expect(submit).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(cancel).toBeFocused()
      await page.keyboard.press('Escape')
    }
    await expect(action).toBeFocused()
    await expect(action).toBeInViewport()
    expect(writes).toHaveLength(count)
    await activate(action)
    await checkReview(label, target)
    expect(writes).toHaveLength(count)
    await activate(submit)
    await expect(dialog.getByRole('status')).toHaveText(result)
    await expect(close).toBeFocused()
    await fit()
  }
  async function follow(source: typeof venue) {
    await activate(matches.getByRole('link', { name: source.label, exact: true }))
    await expect(page).toHaveURL(source.href)
    await expect(page.getByTestId('user-message')).toHaveText([source.text])
    await expect(page.getByTestId('assistant-text')).toHaveText(['OK'])
    await expect(page.getByTestId('composer-input')).toBeEditable()
  }
  async function dismiss() {
    const panel = (await dialog.boundingBox())!
    expect((await close.boundingBox())!.x).toBeGreaterThan(panel.x + panel.width / 2)
    await activate(close)
    await expect(trigger).toBeFocused()
  }

  const before = zh ? '早班简报｜签到地点：榆叶北廊，时间：08:35。现场请携带蓝色胸牌。' : 'Morning notes — Check-in: Alder Arcade, 09:20. Bring the amber badge.'
  if (touch) {
    await ask(before)
    await excerpt(matches, venue)
    await follow(venue)
  }
  await ask(before)
  await expect(summary).toContainText(venue.fact)
  await excerpt(matches, venue)
  await excerpt(pending, time)
  await excerpt(matches, time)
  await expect(dialog.getByRole('link')).toHaveCount(3)
  await expect(dialog.getByRole('button')).toHaveCount(5)
  await fit()
  for (const group of [pending, matches]) {
    const action = forget(group, time)
    await activate(action)
    await checkReview(confirmForget, time.label)
    await expect(dialog).toContainText(time.fact)
    await expect(dialog).not.toContainText(venue.fact)
    if (touch) {await activate(cancel)} else {await page.keyboard.press('Escape')}
    await expect(action).toBeFocused()
    await expect(action).toBeInViewport()
    expect(writes).toEqual([])
  }
  await confirm(forget(matches, venue), confirmForget, venue.label, zh ? '已遗忘该来源的自动记忆。' : 'Memory from this source removed.')
  expect(writes).toEqual([{ action: 'forget', source: venue.href }, 'commit'])
  await retained()
  await dismiss()
  await activate(trigger)
  await retained()
  await follow(time)

  await ask(zh ? '早班简报｜签到地点：待定，时间：08:35。现场请携带蓝色胸牌。' : 'Morning notes — Check-in: TBD, 09:20. Bring the amber badge.')
  await retained()
  await confirm(clear, zh ? '确认清空' : 'Clear all memory', project, zh ? '已清空项目自动记忆。' : 'Project memory cleared.')
  await expect(dialog.getByRole('link')).toHaveCount(0)
  await expect(dialog).not.toContainText(time.fact)
  await expect(dialog.getByRole('button')).toHaveCount(1)
  await dismiss()

  await ask(zh ? '早班简报｜签到地点：待定，时间：待定。现场请携带蓝色胸牌。' : 'Morning notes — Check-in: TBD, TBD. Bring the amber badge.')
  await expect(dialog).toContainText(zh ? '本次首问没有可展示的自动记忆。' : 'No automatic memory to show for this first prompt.')
  await dismiss()
  expect(writes).toEqual([{ action: 'forget', source: venue.href }, 'commit', { action: 'clear' }, 'commit'])
  for (const source of [venue, time]) {expect(await source.original()).toEqual(source.before)}
}

test('forgetting one source then clearing memory changes new private answers, not the original chats, preferences or brief', async ({ browser, context, baseURL }) => {
  test.setTimeout(180_000)
  const api = await ownerClient(context, baseURL!)
  const fairs = await Promise.all([prepare(api, true, true), prepare(api, false, false)])
  for (const fair of fairs) {
    await test.step(fair.project, async () => {
      const { zh, touch } = fair
      const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }
      const page = await browser.newPage({ baseURL, storageState: ownerState, viewport, hasTouch: touch, isMobile: touch,
        locale: zh ? 'zh-CN' : 'en-US', colorScheme: touch ? 'dark' : 'light' })
      try {await review(page, api, fair)} finally {await page.close()}
    })
  }
})
