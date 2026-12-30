import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FollowUpAction } from '@bangent/sdk'
import { writeFile } from 'node:fs/promises'
import { capture, expectChatSurface, expectPresented } from './capture'
import { expectUpperEditor, pressAt } from './home-entry'
import { ownerState } from './owner'
import { ownerClient } from './owner-client'

type Sessions = Awaited<ReturnType<typeof ownerClient>>['sessions']

async function ask(sessions: Sessions, project: string, title: string, text: string) {
  const { id } = await sessions.create({ project })
  await sessions.rename(id, title)
  await sessions.prompt(id, { text })
  await expect.poll(async () => (await sessions.get(id)).view.dialogs[0]?.method).toBe('confirm')
  return id
}

async function digest(sessions: Sessions, project: string, title: string) {
  const daily = new Date().toISOString().slice(11, 16)
  const id = await ask(sessions, project, title, `[[follow_up: {"action":"digest","language":"en","daily":"${daily}","timeZone":"UTC"}]]`)
  const [question] = (await sessions.get(id)).view.dialogs
  await sessions.answer(id, question.id, { confirmed: true })
  await expect.poll(async () => (await sessions.get(id)).view.resultId).toBeTruthy()
  return { id, daily }
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
}

async function tap(button: Locator) {
  await button.scrollIntoViewIfNeeded()
  const box = (await button.boundingBox())!
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
  await button.tap()
}

// Only record changes between paints; the initial editor can precede both lists.
function observeEntry() {
  let previous = ''
  const frame = () => {
    if (performance.getEntriesByName('home-ready').length) {return}
    const input = document.querySelector('[data-testid="composer-input"]')
    if (input) {
      const { x, y, width, height } = input.getBoundingClientRect()
      const detail = { x, y, width, height, hit: document.elementFromPoint(x + width / 2, y + height / 2) === input,
        focus: document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName,
        sections: [...document.querySelectorAll('footer section')].map(section => section.getAttribute('data-testid')) }
      const state = JSON.stringify(detail)
      if (state !== previous) {performance.mark('home-entry', { detail }); previous = state}
    }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

async function emptyBounds(page: Page) {
  const bounds = await page.evaluate(() => {
    const root = document.documentElement
    const footer = document.querySelector('main footer')!
    const bottom = document.querySelector('[data-testid="composer"]')!.getBoundingClientRect().bottom
    const controls = 'button,input,textarea,select,summary,a[href],[tabindex],[contenteditable="true"],[role="button"],[role="link"],[role="textbox"]'
    const targets = [...document.querySelectorAll(controls)].flatMap(el => {
      if (!el.getClientRects().length) {return []}
      const { top, bottom, left, right } = el.getBoundingClientRect()
      const name = el.getAttribute('aria-label') || el.textContent?.trim() || el.getAttribute('data-testid') || el.tagName
      return [{ name, top, bottom, left, right }]
    })
    return { height: root.clientHeight, width: root.clientWidth, scrollHeight: root.scrollHeight,
      footer: { height: footer.clientHeight, scrollHeight: footer.scrollHeight }, bottom, targets }
  })
  expect(bounds.height).toBe(844)
  expect(bounds.scrollHeight).toBeLessThanOrEqual(bounds.height)
  expect(bounds.footer.scrollHeight).toBeLessThanOrEqual(bounds.footer.height)
  expect(bounds.targets.filter(t => t.top < 0 || t.left < 0 || t.right > bounds.width || t.bottom > Math.min(bounds.height, bounds.bottom))).toEqual([])
  const names = bounds.targets.map(t => t.name)
  expect(names).toEqual([...new Set(names)])
  await expect(page.getByRole('button', { name: '记忆与偏好' })).toHaveCount(1)
  return bounds
}

async function homeShots(page: Page, stage: 'home-empty' | 'home' | 'home-pending' | 'home-receipt' | 'home-returned', anchor: number) {
  const dir = process.env.CHAT_UI_SCREENSHOT_DIR
  const width = page.viewportSize()!.width
  const initial = stage === 'home-empty' || stage === 'home'
  const input = page.getByTestId('composer-input')
  expect((await input.boundingBox())!.y, stage).toBe(anchor)
  if (!dir && !initial) {return}
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
    await expectChatSurface(page, colorScheme)
    await fits(page)
    if (initial) {
      await expectPresented(page.getByTestId('composer-input'))
      expect(await page.locator('main footer').evaluate(footer => [scrollY, footer.scrollTop])).toEqual([0, 0])
    }
    const bounds = stage === 'home-empty' && width === 390 ? await emptyBounds(page) : undefined
    if (dir) {
      const name = `${stage}-${width}-${colorScheme}`
      if (stage === 'home-pending' || stage === 'home-receipt') {
        await expectPresented(page.getByRole('dialog').getByRole('button', { name: '关闭' }))
      }
      await capture(page, name)
      const record = await page.evaluate(() => {
        performance.mark('home-ready')
        const root = document.documentElement
        const focus = document.activeElement
        const boxes = [...document.querySelectorAll('main header button, main footer h1, [data-testid="composer"], [data-testid="composer-input"], main footer section, main footer button, main footer bdi, [role="dialog"]')].map(el => {
          const { x, y, width, height, bottom } = el.getBoundingClientRect()
          return { target: el.getAttribute('data-testid') ?? el.textContent, x, y, width, height, bottom,
            hit: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)) }
        })
        return { root: [root.clientWidth, root.scrollWidth], scroll: [scrollY, document.querySelector('main footer')?.scrollTop],
          coarse: matchMedia('(pointer: coarse)').matches, focus: focus?.getAttribute('data-testid') ?? focus?.getAttribute('aria-label') ?? focus?.tagName,
          draft: document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value, boxes,
          entry: performance.getEntriesByName('home-entry').map(mark => ({ at: mark.startTime, detail: 'detail' in mark ? mark.detail : null })) }
      })
      await writeFile(`${dir}/${name}.json`, JSON.stringify({ ...record, bounds }, null, 2))
    }
    const editor = (await input.boundingBox())!
    expectUpperEditor(page, editor)
    expect(editor.y, `${stage} ${colorScheme}`).toBe(anchor)
    if (stage === 'home') {
      for (const id of ['home-feed', 'home-loops', 'recent-sessions']) {await expectPresented(page.getByTestId(id))}
      for (const title of ['开馆前的集合安排', '志愿者排班与报名进展']) {
        const source = page.getByText(`周末书展 · ${title}`, { exact: true })
        await expectPresented(source)
        expect(await source.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      }
      const last = page.getByTestId('recent-session-row').last()
      await expectPresented(last)
      const box = (await last.boundingBox())!
      expect(page.viewportSize()!.height - box.y - box.height).toBeGreaterThanOrEqual(24)
    }
  }
}

test('a question answered by touch closes on desktop without losing the draft or stopping the digest', async ({ browser, context, baseURL }) => {
  const api = await ownerClient(context, baseURL!)
  await expect.poll(async () => (await api.settings.diagnostics()).model.provider).toBe('fake')
  const { id: project } = await api.createProject({ name: '周末书展' })
  const home = `/?project=${encodeURIComponent(project)}`
  const pageFor = (touch: boolean) => browser.newPage({ baseURL, storageState: ownerState, locale: 'zh-CN',
    viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: touch, isMobile: touch })
  const desk = await pageFor(false)
  const phone = await pageFor(true)
  const anchors = new Map<Page, number>()
  const shots = (page: Page, stage: Parameters<typeof homeShots>[1]) => homeShots(page, stage, anchors.get(page)!)
  try {
    for (const page of [desk, phone]) {
      if (process.env.CHAT_UI_SCREENSHOT_DIR) {await page.addInitScript(observeEntry)}
      const loaded = Promise.all(['/api/workbench', '/api/sessions'].map(path => page.waitForResponse(response => {
        const url = new URL(response.url())
        return url.pathname === path && url.searchParams.get(path === '/api/workbench' ? 'project' : 'scope') === project && response.ok()
      })))
      await page.goto(home)
      await loaded
      await expect(page.getByRole('button', { name: '记忆与偏好' })).toBeVisible()
      await expect(page.getByTestId('model-button')).toContainText('Fake 1')
      await expect(page.locator('main footer section')).toHaveCount(0)
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(page === phone)
      anchors.set(page, (await page.getByTestId('composer-input').boundingBox())!.y)
      await shots(page, 'home-empty')
    }
    const { id, daily } = await digest(api.sessions, project, '志愿者排班与报名进展')
    const question = await ask(api.sessions, project, '开馆前的集合安排',
      '[[project_default: {"action":"add","text":"早班志愿者在北门签到，雨天改到服务台。","language":"zh"}]]')
    for (const page of [desk, phone]) {
      await page.goto(home)
      await expect(page.getByTestId('empty-state')).toBeVisible()
      await expect(page.getByTestId('recent-sessions')).toContainText('开馆前的集合安排')
      await expect(page.getByTestId('recent-session-row')).toHaveCount(2)
      await expect(page.getByTestId('home-feed')).toContainText('待你拍板 1')
      await expect(page.getByTestId('home-feed')).toContainText('周末书展 · 开馆前的集合安排')
      const loop = page.getByTestId('home-loops').getByRole('button', { name: /志愿者排班与报名进展/ })
      await expect(loop).toContainText(`${daily} UTC`)
      await expect(loop).toContainText('运行中')
      await expect(loop).toContainText('周末书展 · 志愿者排班与报名进展')
      await shots(page, 'home')
      if (page === phone && process.env.CHAT_UI_SCREENSHOT_DIR) {
        await expectPresented(phone.getByTestId('recent-session-row').last())
        await capture(phone, 'home-390-recent')
      }
    }
    const input = desk.getByTestId('composer-input')
    const feed = desk.getByTestId('home-feed')
    const dialog = desk.getByRole('dialog')
    await input.click()
    await expect(input).toBeFocused()
    await input.fill('核对周六下午的排班')
    await feed.getByRole('button', { name: '待你拍板 1' }).press('Enter')
    await expect(dialog.getByTestId('ask-detail')).toContainText('雨天改到服务台')
    await shots(desk, 'home-pending')
    await capture(desk, 'desktop-pending')
    const phoneInput = phone.getByTestId('composer-input')
    await phoneInput.tap()
    await expect(phoneInput).toBeFocused()
    await phoneInput.fill('核对周六上午的排班')
    await tap(phone.getByTestId('home-feed').getByRole('button', { name: /开馆前的集合安排/ }))
    await expect(phone.getByTestId('ask-detail')).toContainText('雨天改到服务台')
    await shots(phone, 'home-pending')
    await tap(phone.getByTestId('ask-no'))
    await expect(phone.getByRole('dialog')).toContainText('已收到答复。')
    await expect(phone.getByTestId('home-feed')).toHaveCount(0)
    await shots(phone, 'home-receipt')
    await capture(phone, 'touch-receipt')
    await tap(phone.getByRole('dialog').getByRole('button', { name: '关闭' }))
    await expect(phone.getByTestId('empty-state')).toBeFocused()
    await expect(phoneInput).toHaveValue('核对周六上午的排班')
    await expect(phone.getByTestId('home-loops')).toContainText('运行中')
    await shots(phone, 'home-returned')
    await desk.bringToFront()
    await expect(dialog).toContainText('这个问题已关闭。')
    await expect(dialog.getByTestId('ask-yes')).toHaveCount(0)
    await expect(feed).toHaveCount(0)
    await shots(desk, 'home-receipt')
    await desk.keyboard.press('Escape')
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('核对周六下午的排班')
    await expect(desk.getByTestId('home-loops')).toContainText('运行中')
    await shots(desk, 'home-returned')
    await capture(desk, 'desktop-returned')
    expect((await api.sessions.get(question)).view.dialogs).toEqual([])
    expect((await api.sessions.followUps(id)).items).toMatchObject([{ paused: false }])
    await expect.poll(async () => (await api.sessions.get(question)).view.running).toBe(false)
  } finally {
    await desk.close()
    await phone.close()
  }
  await api.deleteProject(project)
})

test('each visible work section and the last removal leave the editor at the same upper anchor', async ({ page, baseURL }) => {
  const api = await ownerClient(page.context(), baseURL!)
  const { id: project } = await api.createProject({ name: 'Saturday volunteers' })
  const question = await ask(api.sessions, project, 'Shift', '[[project_default: {"action":"add","text":"Meet at 9 am","language":"en"}]]')
  await page.goto(`/?project=${encodeURIComponent(project)}`)
  const input = page.getByTestId('composer-input')
  const editorTop = async () => {
    await expectPresented(input)
    return (await input.boundingBox())!.y
  }
  await input.fill('Keep this draft')
  await expect(page.getByTestId('home-feed')).toContainText('Shift')
  await expect(page.getByTestId('recent-sessions')).toHaveCount(0)
  const waiting = await editorTop()
  const original = (await input.boundingBox())!
  expectUpperEditor(page, original)
  await pressAt(page, original)
  await expect(input).toBeFocused()
  const [prompt] = (await api.sessions.get(question)).view.dialogs
  await api.sessions.answer(question, prompt.id, { confirmed: false })
  await expect(page.getByTestId('home-feed')).toHaveCount(0)
  expect(await editorTop()).toBe(waiting)
  await expect(input).toBeFocused()
  await pressAt(page, original)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Keep this draft')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await input.clear()
  await expect(page.getByTestId('recent-sessions')).toContainText('Shift')
  expect(await editorTop()).toBe(waiting)
  await digest(api.sessions, project, 'Shift updates')
  await input.fill('Keep this draft')
  await expect(page.getByTestId('home-loops')).toContainText('Shift updates')
  await expect(page.getByTestId('home-feed')).toHaveCount(0)
  await expect(page.getByTestId('recent-sessions')).toHaveCount(0)
  expect(await editorTop()).toBe(waiting)
  await page.close()
  await api.deleteProject(project)
})

test('a project reviews only its selected private work and confirms the exact schedule in place', async ({ page, baseURL }) => {
  const api = await ownerClient(page.context(), baseURL!)
  const { sessions } = api
  const { id: project } = await api.createProject({ name: 'Weekday notices' })
  const { id: other } = await api.createProject({ name: 'Weekend notices' })
  const home = `/?project=${encodeURIComponent(project)}`
  const { id, daily } = await digest(sessions, project, 'Morning handover')
  const question = await ask(sessions, project, 'Venue', '[[project_default: {"action":"add","text":"Meet by the north gate","language":"en"}]]')
  const weekend = await digest(sessions, other, 'Weekend handover')
  const reads: Array<string> = []
  const writes: Array<FollowUpAction> = []
  const acknowledgements: Array<string> = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (request.method() === 'GET' && /^\/api\/sessions\/[^/]+(?:\/follow-ups)?$/.test(pathname)) {reads.push(pathname)}
    if (request.method() === 'POST' && pathname.endsWith('/follow-ups')) {writes.push(request.postDataJSON())}
    if (pathname.endsWith('/result/ack')) {acknowledgements.push(pathname)}
  })
  const feed = page.getByTestId('home-feed')
  const loops = page.getByTestId('home-loops')
  const row = loops.getByRole('button', { name: /Morning handover/ })
  const dialog = page.getByRole('dialog')
  const action = (name: string) => dialog.getByRole('button', { name, exact: true })
  const input = page.getByTestId('composer-input')
  await page.goto('/')
  await expect(loops).toContainText('Weekend notices · Weekend handover')
  await expect(row).toContainText(project)
  await page.goto(home)
  await expect(feed).toContainText('Venue')
  await expect(row).toContainText(`${daily} UTC`)
  await expect(loops).not.toContainText('Weekend handover')
  for (const width of [1440, 768]) {
    await page.setViewportSize({ width, height: 900 })
    await fits(page)
    const [editor, waiting, ongoing] = await Promise.all([input.boundingBox(), feed.boundingBox(), loops.boundingBox()])
    expect(waiting!.y).toBeGreaterThanOrEqual(editor!.y + editor!.height)
    expect(ongoing!.y).toBeGreaterThanOrEqual(waiting!.y + waiting!.height)
    if (width === 768) {await capture(page, 'home-768')}
  }
  await input.fill('Keep this draft')
  await page.getByTestId('attach-input').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
  expect(reads).toEqual([])
  await feed.getByRole('button', { name: /Venue/ }).press('Enter')
  await expect(action('Open original chat')).toBeVisible()
  await expect(dialog.getByTestId('ask-detail')).toContainText('Meet by the north gate')
  expect(reads).toEqual([`/api/sessions/${question}`])
  await dialog.getByTestId('ask-yes').press('Enter')
  await expect(dialog).toContainText('Response received.')
  await expect(feed).toHaveCount(0)
  await page.keyboard.press('Escape')
  await row.press('Enter')
  const pause = action('Pause · Daily project digest')
  await pause.press('Enter')
  await expect(action('Go back')).toBeFocused()
  await capture(page, 'loop-confirm')
  await action('Go back').press('Enter')
  await expect(pause).toBeFocused()
  expect(writes).toEqual([])
  const [running] = (await sessions.followUps(id)).items
  await pause.press('Enter')
  await action('Confirm pause').press('Enter')
  await expect(loops).toContainText('Paused')
  const [paused] = (await sessions.followUps(id)).items
  expect(paused.paused).toBe(true)
  expect(paused.version).not.toBe(running.version)
  await action('Resume · Daily project digest').press('Enter')
  await action('Confirm resume').press('Enter')
  await expect(loops).toContainText('Running')
  await page.keyboard.press('Escape')
  await expect(row).toBeFocused()
  await row.press('Enter')
  const [resumed] = (await sessions.followUps(id)).items
  const cancel = action('Cancel follow-up · Daily project digest')
  await cancel.press('Enter')
  await page.route(`**/sessions/${id}/follow-ups`, async route => {
    if (route.request().method() === 'POST') {
      await sessions.changeFollowUp(id, { id: resumed.id, version: resumed.version, action: 'pause' })
    }
    await route.continue()
  }, { times: 1 })
  const conflict = page.waitForResponse(response => response.url().endsWith(`/${id}/follow-ups`) && response.status() === 409)
  await action('Confirm cancellation').press('Enter')
  await conflict
  await expect(loops).toContainText('Paused')
  await expect(dialog.getByRole('alert')).toContainText('The confirmation is out of date.')
  await page.keyboard.press('Escape')
  const [changed] = (await sessions.followUps(id)).items
  await row.press('Enter')
  await cancel.press('Enter')
  await action('Confirm cancellation').press('Enter')
  await expect(loops).toHaveCount(0)
  await expect(dialog).toContainText('This follow-up has ended.')
  await page.keyboard.press('Escape')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Keep this draft')
  await expect(page.getByTestId('attachment-name')).toHaveText('notes.txt')
  expect(acknowledgements).toEqual([])
  expect(writes).toEqual([
    { id: running.id, version: running.version, action: 'pause' },
    { id: paused.id, version: paused.version, action: 'resume' },
    { id: resumed.id, version: resumed.version, action: 'cancel' },
    { id: changed.id, version: changed.version, action: 'cancel' },
  ])
  expect((await sessions.followUps(weekend.id)).items).toHaveLength(1)
  await page.close()
  await api.deleteProject(project)
  await api.deleteProject(other)
})

test.describe('narrow touch', () => {
  test.use({ locale: 'zh-CN', colorScheme: 'dark', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test('open the source from a digest, return to the draft, then visit a question without answering', async ({ page, baseURL }) => {
    const api = await ownerClient(page.context(), baseURL!)
    const { sessions } = api
    const { id: project } = await api.createProject({ name: '家庭日程' })
    const { id } = await digest(sessions, project, '每日汇总')
    const question = await ask(sessions, project, '集合地点', '[[project_default: {"action":"add","text":"从北门出发","language":"zh"}]]')
    await page.goto(`/?project=${encodeURIComponent(project)}`)
    const input = page.getByTestId('composer-input')
    const row = page.getByTestId('home-loops').getByRole('button', { name: /项目日报/ })
    const original = page.getByRole('dialog').getByRole('button', { name: /^打开原对话/ })
    await expect(row).toContainText('运行中')
    await input.fill('周六回程再安排')
    await fits(page)
    await tap(row)
    await expect(original).toContainText('每日汇总')
    await fits(page)
    await tap(original)
    await expect(page).toHaveURL(`/s/${id}`)
    await expect(input).toBeEditable()
    await page.goBack()
    await expect(input).toHaveValue('周六回程再安排')
    await tap(page.getByTestId('home-feed').getByRole('button', { name: /集合地点/ }))
    await expect(page.getByTestId('ask-detail')).toContainText('从北门出发')
    await fits(page)
    await tap(original)
    await expect(page).toHaveURL(`/s/${question}`)
    await tap(page.getByTestId('ask-no'))
    await expect.poll(async () => (await sessions.get(question)).view.running).toBe(false)
    await page.close()
    await api.deleteProject(project)
  })
})
