import type { Client } from '@bangent/sdk'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import tokens from '../../../docs/design/tokens.json' with { type: 'json' }
import { capture, expectChatSurface, expectPresented, rgb } from './capture'
import { e2eRoot, ownerState } from './owner'
import { ownerClient } from './owner-client'

const protocol = /\bv1\b|##|Decision:|\[\[(?:decision|follow_up|project_default):|thread_id|rollout_summaries/i

async function prepare(api: Client, zh: boolean, touch: boolean, name?: string) {
  const { sessions } = api
  const { id: project } = await api.createProject({ name: name ?? (zh ? '书展志愿服务' : 'Book fair volunteers') })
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
  const clear = button(zh ? '清空记忆' : 'Clear memory', dialog)
  const save = button(zh ? '保存' : 'Save', dialog)
  const entry = button(zh ? '记忆与偏好' : 'Memory & preferences')
  const trigger = button(zh ? '首问参考的记忆' : 'Memory for this first prompt')
  const footer = () => clear.or(close).evaluateAll(buttons => ({
    root: [document.documentElement.clientWidth, document.documentElement.scrollWidth],
    actions: buttons.map(el => {
      const { x, y, width, height } = el.getBoundingClientRect()
      const { backgroundColor, borderColor, borderStyle, borderWidth } = getComputedStyle(el)
      const hit = el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      return { label: el.textContent, x, y, width, height, hit, enabled: el.matches(':enabled'), focused: el === document.activeElement,
        backgroundColor, borderColor, borderStyle, borderWidth, animations: el.getAnimations().length }
    }),
  }))
  async function memoryShot(name: 'first-memory' | 'first-prompt', target: Locator) {
    const dir = process.env.CHAT_UI_SCREENSHOT_DIR
    if (!dir) {return}
    const width = page.viewportSize()!.width
    const modes: Array<'light' | 'dark'> = touch ? ['light', 'dark'] : ['dark', 'light']
    for (const colorScheme of modes) {
      const shot = `${name}-${width}-${colorScheme}`
      await page.emulateMedia({ colorScheme })
      await expectChatSurface(page, colorScheme)
      await expectPresented(target)
      if (name === 'first-prompt') {
        await capture(page, shot)
        continue
      }
      await expectPresented(clear)
      const colors = tokens.color[colorScheme]
      const idle = { backgroundColor: rgb(colors.surface), borderColor: rgb(colors.hairline), borderStyle: 'solid',
        borderWidth: `${tokens.border.hairline}px`, animations: 0, hit: true, enabled: true }
      const expected = { root: [width, width], actions: [idle, idle] }
      await expect.poll(footer, { message: `${shot}: settled clear and close buttons` }).toMatchObject(expected)
      await expect(close).toBeFocused()
      const before = await footer()
      expect(before).toMatchObject(expected)
      await capture(page, shot)
      const after = await footer()
      expect(after).toEqual(before)
      writeFileSync(join(dir, `${shot}.json`), JSON.stringify({ before, after }, null, 2))
    }
  }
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
  await activate(entry)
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
  await activate(close)
  await expect(entry).toBeFocused()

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
  const summary = section(zh ? '记住的事' : 'What I remember')
  const pending = section(zh ? '最近记下' : 'Recently added')
  const matches = section(zh ? '与这次提问有关' : 'Related to your question')
  const row = (group: Locator, source: typeof venue) => group.getByRole('listitem').filter({ hasText: source.fact })
  const forget = (group: Locator, source: typeof venue) => button(zh ? `遗忘来源「${source.label}」` : `Forget source: ${source.label}`, row(group, source))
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
    await expect(action).toHaveAccessibleDescription(`${heading} ${source.fact}`)
    await expect(dialog).not.toContainText(protocol)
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
    await expect(dialog).not.toContainText(protocol)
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
  await memoryShot('first-memory', close)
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
  await expect(trigger).toHaveCSS('border-color', 'rgba(0, 0, 0, 0)')
  await memoryShot('first-prompt', trigger)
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

test('opening an untrusted project on touch never starts a chat or grants access', async ({ page, browser, baseURL }) => {
  const api = await ownerClient(page.context(), baseURL!)
  const project = await api.createProject({ name: 'Unreviewed fair' })
  mkdirSync(join(project.path, '.pi'), { recursive: true })
  writeFileSync(join(project.path, '.pi/settings.json'), '{}')
  const phone = await browser.newPage({ baseURL, storageState: ownerState, viewport: { width: 390, height: 844 }, hasTouch: true,
    isMobile: true, locale: 'zh-CN', colorScheme: 'dark' })
  const changes: Array<string> = []
  phone.on('request', request => {
    if (['POST', 'PATCH'].includes(request.method())) {changes.push(new URL(request.url()).pathname)}
  })
  try {
    await phone.goto(`/?project=${encodeURIComponent(project.id)}`)
    const entry = phone.getByRole('button', { name: '记忆与偏好' })
    await entry.tap()
    const dialog = phone.getByRole('dialog')
    await expect(dialog).toContainText('尚未信任这个项目')
    await expect(dialog.getByRole('link')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '清空记忆' })).toHaveCount(0)
    await expect(dialog.getByTestId('trust-folder')).toHaveCount(0)
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    await dialog.getByRole('button', { name: '关闭' }).tap()
    await expect(entry).toBeFocused()
    expect(changes).toEqual([])
    expect(await api.projectMemory(project.id)).toEqual({ status: 'untrusted' })
  } finally {
    await phone.close()
    await api.deleteProject(project.id)
  }
})

test('the home review reads only on demand and forgets a whole source against the version on screen', async ({ page, baseURL }) => {
  test.setTimeout(180_000)
  const api = await ownerClient(page.context(), baseURL!)
  const { project, venue, time } = await prepare(api, false, false, 'Fair planning')
  const home = `/?project=${encodeURIComponent(project)}`
  await api.sessions.rename(venue.id, `Decision: ${venue.label} [[follow_up: {"action":"digest"}]]`)
  await api.sessions.rename(time.id, `[[project_default: {"text":"${time.label}"}]]`)
  const entry = page.getByRole('button', { name: 'Memory & preferences', exact: true })
  const dialog = page.getByRole('dialog')
  const action = (name: string) => dialog.getByRole('button', { name, exact: true })
  const forget = action(`Forget source: ${venue.label}`)
  const input = page.getByTestId('composer-input')
  const reads: Array<string> = []
  const posts: Array<string> = []
  const changes: Array<unknown> = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'GET' && /\/(memory|default-count)$/.test(path)) {reads.push(path)}
    if (request.method() === 'POST' && /\/(sessions|trust)$/.test(path)) {posts.push(path)}
    if (request.method() === 'PATCH' && path.endsWith('/memory')) {changes.push(request.postDataJSON())}
  })
  await page.goto(home)
  await expect(page.getByTestId('recent-sessions')).toContainText(venue.label)
  await expect(page.getByTestId('recent-sessions')).not.toContainText(protocol)
  await expect(page.getByRole('button', { name: 'Private defaults' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Project brief' })).toHaveCount(0)
  expect(reads).toEqual([])
  await input.fill('Keep my notes')
  await page.getByTestId('attach-input').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
  await entry.press('Enter')
  await expect(forget).toHaveAccessibleDescription(`From your chats ${venue.fact}`)
  await capture(page, 'memory-sources')
  await expect(dialog).not.toContainText(protocol)
  await expect(dialog.getByRole('link', { name: time.label, exact: true })).toHaveAttribute('href', time.href)
  expect(reads.sort()).toEqual(['default-count', 'memory'].map(name => `/api/projects/${encodeURIComponent(project)}/${name}`))
  await forget.press('Enter')
  await expect(action('Cancel')).toBeFocused()
  await expect(dialog).not.toContainText(protocol)
  await page.keyboard.press('Escape')
  await expect(forget).toBeFocused()
  await action('Clear memory').press('Enter')
  await expect(action('Cancel')).toBeFocused()
  await action('Cancel').press('Enter')
  await expect(action('Clear memory')).toBeFocused()
  expect(changes).toEqual([])
  expect(posts).toEqual([])
  await dialog.getByRole('link', { name: venue.label, exact: true }).press('Enter')
  await expect(page).toHaveURL(venue.href)
  await expect(input).toBeEditable()
  await page.goBack()
  await expect(input).toHaveValue('Keep my notes')
  await expect(page.getByTestId('attachment-name')).toHaveText('notes.txt')
  await page.setViewportSize({ width: 768, height: 900 })
  await entry.press('Enter')
  await forget.press('Enter')
  await expect(action('Cancel')).toBeFocused()
  await api.sessions.rename(time.id, 'Saturday shifts')
  const conflict = page.waitForResponse(response => response.url().endsWith('/memory') && response.status() === 409)
  await action('Forget this source').press('Enter')
  await conflict
  await expect(dialog.getByRole('alert')).toContainText('Memory or access changed')
  await expect(dialog).not.toContainText(venue.fact)
  await action('Retry').press('Enter')
  await expect(dialog.getByRole('link', { name: 'Saturday shifts' })).toHaveAttribute('href', time.href)
  expect(changes).toHaveLength(1)
  await forget.press('Enter')
  await action('Forget this source').press('Enter')
  await expect(action('Close')).toBeFocused()
  await expect(dialog).not.toContainText(venue.fact)
  await expect(dialog).toContainText(time.fact)
  await capture(page, 'memory-forgotten-768')
  expect(changes).toEqual([0, 1].map(() => ({ action: 'forget', source: venue.href, confirmed: true, revision: expect.any(String) })))
  expect(changes[0]).not.toEqual(changes[1])
  expect(posts).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  await action('Close').press('Enter')
  await expect(entry).toBeFocused()
  await page.getByTestId('attachment-remove').click()
  const ask = async (answer: string) => {
    await input.fill('What are the book fair check-in venue and time? Write our usual notice with what to bring. Mark unknowns TBD.')
    await input.press('Enter')
    await expect(page.getByTestId('assistant-text')).toHaveText([answer])
  }
  await ask('Check-in: TBD, 09:20.')
  await page.goto(home)
  await entry.press('Enter')
  await action('Clear memory').press('Enter')
  await expect(action('Cancel')).toBeFocused()
  expect(changes).toHaveLength(2)
  await action('Clear all memory').press('Enter')
  await expect(dialog.getByRole('status')).toHaveText('Project memory cleared.')
  await expect(dialog.getByRole('link')).toHaveCount(0)
  expect(changes).toHaveLength(3)
  expect(changes[2]).toEqual({ action: 'clear', confirmed: true, revision: expect.any(String) })
  await action('Close').press('Enter')
  await ask('Check-in: TBD, TBD.')
  await expect.poll(async () => (await api.projectMemory(project)).status).toBe('empty')
})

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
