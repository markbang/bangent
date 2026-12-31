import type { Client } from '@bangent/sdk'
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { capture, expectPresented } from './capture'
import { afterDismiss, aimAtEditor, expectStableEntry, frames, hold, observeHome, pressAt, pressOriginal, stage, witnessLayer } from './home-entry'
import { exhibition, homeStep, test } from './home-project'
import { observeWorkRead } from './home-work-read'

const draft = '核对周六上午的排班'
const title = '开馆前的集合安排'

async function seed(api: Client, project: string, kind: 'full' | 'question' | 'recent' | 'empty') {
  const { sessions } = api
  if (kind === 'empty') {return}
  const start = async (name: string, text: string) => {
    const { id } = await sessions.create({ project })
    await sessions.rename(id, name)
    await sessions.prompt(id, { text })
    return id
  }
  if (kind === 'recent') {
    const id = await start(title, '[[echo]] 北门签到')
    await expect.poll(async () => (await sessions.get(id)).view.resultId).toBeTruthy()
    return
  }
  if (kind === 'full') {
    const daily = new Date().toISOString().slice(11, 16)
    const loop = await start('志愿者排班与报名进展', `[[follow_up: {"action":"digest","language":"en","daily":"${daily}","timeZone":"UTC"}]]`)
    await expect.poll(async () => (await sessions.get(loop)).view.dialogs[0]?.method).toBe('confirm')
    await sessions.answer(loop, (await sessions.get(loop)).view.dialogs[0].id, { confirmed: true })
    await expect.poll(async () => (await sessions.get(loop)).view.resultId).toBeTruthy()
  }
  const id = await start(title, '[[project_default: {"action":"add","text":"早班志愿者在北门签到，雨天改到服务台。","language":"zh"}]]')
  await expect.poll(async () => (await sessions.get(id)).view.dialogs[0]?.method).toBe('confirm')
  return id
}

async function save(page: Page, name: string) {
  const dir = process.env.CHAT_UI_SCREENSHOT_DIR
  if (!dir) {return}
  const log = await page.evaluate(() => ({ coarse: matchMedia('(pointer: coarse)').matches,
    colorScheme: getComputedStyle(document.documentElement).colorScheme, ...window.homeEntry }))
  await writeFile(`${dir}/${name}.json`, JSON.stringify(log, null, 2))
}

function watchSends(page: Page) {
  const sends: Array<string> = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (request.method() === 'POST' && /^\/api\/sessions(?:\/[^/]+\/prompt)?$/.test(pathname)) {sends.push(pathname)}
  })
  return sends
}

async function typeMore(page: Page, before: string, after: string) {
  const input = page.getByTestId('composer-input')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue(before)
  await page.keyboard.press('End')
  await page.keyboard.insertText(after.slice(before.length))
  await expect(input).toHaveValue(after)
  await stage(page, `typed ${after}`)
}

async function visitMemory(page: Page) {
  const start = await pressOriginal(page, '记忆与偏好')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('记忆与偏好')
  await witnessLayer(dialog, start)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '记忆与偏好' })).toBeFocused()
  await afterDismiss(page)
}

async function tryControls(page: Page, text: string) {
  await stage(page, 'use tools', 'tools')
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), pressOriginal(page, 'attach-button')])
  expect(await picker.element().getAttribute('data-testid')).toBe('attach-input')
  await picker.setFiles([])
  const start = await pressOriginal(page, 'model-button')
  const search = page.getByRole('combobox', { name: '搜索模型' })
  await expect(search).toBeVisible()
  await witnessLayer(search, start)
  await search.press('Escape')
  await expect(search).toHaveCount(0)
  await afterDismiss(page)
  await visitMemory(page)
  await aimAtEditor(page)
  await expect(page.getByTestId('composer-input')).toHaveValue(text)
  await stage(page, 'back from tools', null)
}

async function openWork(page: Page, section: 'home-feed' | 'home-loops', source: string) {
  const id = (await frames(page)).flatMap(frame => Object.entries(frame.targets))
    .find(([name, box]) => box.section === section && name.includes(source) && box.enabled && box.ownsCenter && box.hit === name)?.[0]
  if (!id) {throw new Error(`No exposed ${section} target: ${source}`)}
  const start = await pressOriginal(page, id)
  const dialog = page.getByRole('dialog')
  if (section === 'home-feed') {await expect(dialog.getByTestId('ask-detail')).toContainText('雨天改到服务台')}
  else {await expect(dialog).toContainText(source)}
  await witnessLayer(dialog, start)
}

async function reviewWork(page: Page) {
  await stage(page, 'review work', 'review')
  for (const [section, source] of [['home-feed', '待你拍板 1'], ['home-feed', title], ['home-loops', '志愿者排班与报名进展']] as const) {
    await openWork(page, section, source)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId(section).getByRole('button', { name: new RegExp(source) })).toBeFocused()
    await afterDismiss(page)
  }
  await aimAtEditor(page)
  await stage(page, 'back from review', null)
}

async function answerLast(page: Page, touch: boolean) {
  const input = page.getByTestId('composer-input')
  const row = page.getByTestId('home-feed').getByRole('button', { name: /开馆前的集合安排/ })
  await expectPresented(row)
  await expect(page.locator('main footer section')).toHaveCount(1)
  await stage(page, 'answer last question', 'review')
  await openWork(page, 'home-feed', title)
  const dialog = page.getByRole('dialog')
  const decline = dialog.getByTestId('ask-no')
  await expectPresented(decline)
  await stage(page, 'decline', 'answer')
  await pressAt(page, (await decline.boundingBox())!)
  await expect(dialog).toContainText('已收到答复。')
  await expect(page.locator('main footer section')).toHaveCount(0)
  await stage(page, 'receipt with no remaining section')
  const close = dialog.getByRole('button', { name: '关闭' })
  await expectPresented(close)
  await pressAt(page, (await close.boundingBox())!)
  await expect(touch ? page.getByTestId('empty-state') : input).toBeFocused()
  await expectPresented(input)
  await expect(input).toHaveValue(draft)
  await expect(dialog).toHaveCount(0)
  await afterDismiss(page, 'last section gone')
  await aimAtEditor(page)
  await expect(input).toHaveValue(draft)
  await stage(page, 'back to empty editor', null)
}

const scenarios = [
  { name: 'work-first', seed: 'full', first: 'workbench' },
  { name: 'recent-first', seed: 'full', first: 'sessions' },
  { name: 'recent-only', seed: 'recent', first: 'workbench' },
  { name: 'work-only', seed: 'question', first: 'sessions' },
  { name: 'work-only-refresh', seed: 'question', first: 'sessions' },
  { name: 'empty', seed: 'empty', first: 'sessions' },
  { name: 'empty-refresh', seed: 'empty', first: 'sessions' },
  { name: 'work-failed', seed: 'question', first: 'sessions' },
  { name: 'recent-failed', seed: 'question', first: 'workbench' },
  { name: 'draft', seed: 'question', first: 'workbench' },
  { name: 'controls', seed: 'full', first: 'workbench' },
  { name: 'empty-redelivery', seed: 'empty', first: 'sessions' },
] as const

for (const touch of [true, false]) {
  test.describe(touch ? 'touch home' : 'mouse home', () => {
    test.use({ locale: 'zh-CN', hasTouch: touch, isMobile: touch, viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 } })
    test.beforeEach(async ({ page }) => {await page.addInitScript(observeHome)})

    for (const scenario of scenarios) {
      const { name, first } = scenario
      test(`home targets stay put: ${name}`, async ({ page, baseURL, bookFair: { api, project } }) => {
        test.slow(name === 'controls', 'Exercise every control before and after each response, checking hit targets throughout.')
        // Workspace work spans projects; recents belong only to the editor's (empty) default project.
        const blank = name === 'work-only' || name === 'work-only-refresh' ? await api.createProject({ name: exhibition }) : undefined
        const scope = blank ? undefined : project
        const home = new URL(scope ? `/?project=${encodeURIComponent(scope)}` : '/', baseURL).href
        // An event in another project refreshes this workbench without adding anything to it.
        const interrupt = async () => {
          const other = await api.createProject({ name: exhibition })
          await api.sessions.create({ project: other.id })
        }
        const reads = {
          workbench: await hold(page, 'workbench', scope, name === 'empty-refresh' ? interrupt : undefined),
          sessions: await hold(page, 'sessions', scope),
        }
        const settings = name === 'controls' ? await hold(page, 'settings') : undefined
        const input = page.getByTestId('composer-input')
        const writing = name === 'draft' || name === 'controls'
        const sends = watchSends(page)
        try {
          const question = await seed(api, project, scenario.seed)
          await page.addInitScript(observeWorkRead, { scope, expected: question ? { sessionId: question, project, title } : null })
          await page.goto(home)
          const [initialWork] = await Promise.all([reads.workbench.ready, reads.sessions.ready])
          await expect(page.getByTestId('project-picker')).toContainText(blank?.name ?? project)
          expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch)
          await stage(page, 'both held')
          await expectPresented(input)
          await expectPresented(page.getByRole('button', { name: '记忆与偏好' }))
          await expect(page.getByTestId('empty-state')).toHaveText('新对话')
          for (const id of ['attach-button', 'model-button', 'send-button']) {await expectPresented(page.getByTestId(id))}
          await expect(page.getByTestId('send-button')).toBeDisabled()
          if (name === 'work-first' && process.env.CHAT_UI_SCREENSHOT_DIR) {
            for (const colorScheme of ['dark', 'light'] as const) {
              await page.emulateMedia({ colorScheme })
              await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
              const shot = `home-unresolved-${page.viewportSize()!.width}-${colorScheme}`
              await capture(page, shot)
              await save(page, shot)
            }
          }
          await aimAtEditor(page)
          if (name === 'draft') {await typeMore(page, '', draft)}
          if (settings) {
            await expect(page.getByTestId('model-button')).toHaveText('未选择模型')
            await typeMore(page, '', '核对')
            await tryControls(page, '核对')
            await settings.release()
            await expect(page.getByTestId('model-button')).toContainText('Fake 1')
            await aimAtEditor(page)
          }
          if (name === 'work-only-refresh') {
            // Re-saving the same title refreshes work via the real list stream without changing the expected UI.
            await api.sessions.rename(question!, title)
            await expect.poll(() => initialWork.failure()).toMatchObject({ errorText: 'net::ERR_ABORTED' })
          }
          await reads[first].release()
          await aimAtEditor(page)
          if (settings) {
            await typeMore(page, '核对', '核对周六')
            await tryControls(page, '核对周六')
            if (await page.getByTestId('home-feed').isVisible()) {await reviewWork(page)}
          }
          const second = reads[first === 'sessions' ? 'workbench' : 'sessions']
          const delivered = await second.release(name.endsWith('-failed'), name === 'empty-redelivery' ? interrupt : undefined)
          if (name === 'work-only-refresh' || name === 'empty-refresh' || name === 'empty-redelivery') {
            expect(delivered === initialWork).toBe(false)
            // A fulfilled copy has no browser connection to the server.
            const origin = new URL(home)
            expect(await delivered.existingResponse()?.serverAddr()).toEqual({ ipAddress: origin.hostname, port: Number(origin.port) })
          }
          const feed = page.getByTestId('home-feed')
          const recent = page.getByTestId('recent-sessions')
          const work = !!question && name !== 'work-failed'
          if (work) {
            homeStep(page.context(), 'await-feed')
            await expect(feed).toContainText(title)
            homeStep(page.context(), 'feed-present')
            await expectPresented(feed.getByRole('button', { name: /开馆前的集合安排/ }))
          } else {
            await expect(feed).toHaveCount(0)
            homeStep(page.context(), 'feed-absent')
          }
          if (scenario.seed === 'full') {await expectPresented(page.getByTestId('home-loops'))}
          if (name === 'work-failed') {await expectPresented(page.getByRole('button', { name: '重试' }))}
          if (!writing && !blank && name !== 'recent-failed' && scenario.seed !== 'empty') {
            await expect(recent).toContainText(title)
            await expectPresented(page.getByTestId('recent-session-row').last())
          } else {await expect(recent).toHaveCount(0)}
          await expectPresented(input)
          await expect(input).toBeEditable()
          await expectPresented(page.getByRole('button', { name: '记忆与偏好' }))
          await expect(page.getByTestId('model-button')).toContainText('Fake 1')
          await stage(page, 'settled')
          await aimAtEditor(page)
          if (settings) {
            await typeMore(page, '核对周六', draft)
            await tryControls(page, draft)
            await reviewWork(page)
          }
          if (writing) {
            await expect(input).toHaveValue(draft)
            await expect(recent).toHaveCount(0)
            await expectPresented(page.getByTestId('send-button'))
            await expect(page.getByTestId('send-button')).toBeEnabled()
          }
          if (name === 'draft') {await answerLast(page, touch)}
          if (scenario.seed === 'empty') {
            await expect(page.getByRole('button', { name: '重试' })).toHaveCount(0)
            await expect(page.getByTestId('home-loops')).toHaveCount(0)
            await stage(page, 'visit memory', 'tools')
            await visitMemory(page)
            await aimAtEditor(page)
            await stage(page, 'back from memory', null)
          }
          await expectStableEntry(page, home)
          if (name === 'recent-first' || name === 'work-first') {
            await stage(page, 'visit original recent chat')
            await pressOriginal(page, `recent-session-row:${title}`)
            await expect(page).toHaveURL(`/s/${question}`)
          }
          expect(sends).toEqual([])
        } finally {
          reads.sessions.cancel()
          reads.workbench.cancel()
          settings?.cancel()
          await save(page, `home-entry-${page.viewportSize()!.width}-${name}`)
          await page.close()
        }
      })
    }

    test('a cold draft is editable before the default project arrives', async ({ page, baseURL }) => {
      const projects = await hold(page, 'projects')
      const input = page.getByTestId('composer-input')
      const sends = watchSends(page)
      try {
        await page.goto('/')
        await projects.ready
        await expectPresented(input)
        await stage(page, 'projects held')
        await aimAtEditor(page)
        await typeMore(page, '', '核对')
        await page.keyboard.press('Enter')
        await expect(page.getByTestId('chat-status')).toContainText('正在加载项目')
        await expect(input).toBeEditable()
        await expect(page.getByTestId('send-button')).toBeDisabled()
        await typeMore(page, '核对', draft)
        await stage(page, 'cold draft')
        await projects.release()
        await expect(page.getByTestId('project-picker')).toBeVisible()
        await expect(page.getByTestId('send-button')).toBeEnabled()
        await expect(input).toBeFocused()
        await expect(input).toHaveValue(draft)
        await expect(page.getByTestId('model-button')).toContainText('Fake 1')
        await expect(page.getByTestId('chat-status')).not.toContainText('正在加载项目')
        await stage(page, 'project ready')
        await aimAtEditor(page)
        await expect(input).toHaveValue(draft)
        expect(sends).toEqual([])
        await expectStableEntry(page, new URL('/', baseURL).href, true)
      } finally {
        projects.cancel()
        await save(page, `home-entry-${page.viewportSize()!.width}-cold`)
      }
    })
  })
}
