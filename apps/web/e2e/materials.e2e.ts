import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { mkdtempSync, readdirSync, renameSync, rmdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import tokens from '../../../docs/design/tokens.json' with { type: 'json' }
import { capture, expectChatSurface, expectPresented, rgb } from './capture'
import { e2eWorkspace } from './owner'
import { ownerClient } from './owner-client'

test.use({ locale: 'zh-CN' })

const modes = ['light', 'dark'] as const

async function measure(page: Page) {
  const viewport = page.viewportSize()!
  const layout = await page.evaluate(() => {
    const { innerWidth, innerHeight } = window
    const { clientWidth, scrollWidth, clientHeight, scrollHeight } = document.documentElement
    const coarse = matchMedia('(pointer: coarse)').matches
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;top:0;left:0;width:50vw;height:1em;overflow-y:auto'
    document.body.append(probe)
    try {
      const before = probe.clientWidth
      const content = document.createElement('div')
      content.style.height = '200%'
      probe.append(content)
      if (probe.scrollHeight <= probe.clientHeight) {throw new Error('Scrollbar probe did not overflow vertically')}
      const after = probe.clientWidth
      return {
        innerWidth, innerHeight, clientWidth, scrollWidth, clientHeight, scrollHeight, coarse,
        scrollbar: { before, after, width: before - after },
      }
    } finally {
      probe.remove()
    }
  })
  return { viewport, ...layout }
}

type Layout = Awaited<ReturnType<typeof measure>>

function widthIssue(layout: Layout) {
  const { viewport, innerWidth, clientWidth, scrollWidth, clientHeight, scrollHeight, coarse, scrollbar } = layout
  if (innerWidth !== viewport.width) {return 'viewport width mismatch'}
  if (scrollWidth !== clientWidth) {return 'horizontal root overflow'}
  const gutter = scrollHeight > clientHeight && !coarse ? scrollbar.width : 0
  if (innerWidth - clientWidth !== gutter) {return 'unexplained root gutter'}
  return null
}

type Measurements =
  | { root: Array<number>; layout: Layout; boxes: Array<Awaited<ReturnType<Locator['boundingBox']>>> }
  | { layout: Layout; issue: ReturnType<typeof widthIssue> }
  | { size: Array<number> }
  | Array<string>

async function record(name: string, measurements: Measurements) {
  const dir = process.env.CHAT_UI_SCREENSHOT_DIR ?? ('layout' in measurements ? test.info().outputPath() : undefined)
  if (dir) {await writeFile(join(dir, `${name}.json`), JSON.stringify(measurements, null, 2))}
}

test('the width guard rejects real horizontal root overflow', async ({ page }) => {
  await page.setContent('<!doctype html><div style="width:101vw;height:200vh"></div>')
  const layout = await measure(page)
  const issue = widthIssue(layout)
  await record('overflow', { layout, issue })
  expect(layout.scrollWidth).toBeGreaterThan(layout.clientWidth)
  expect(issue).toBe('horizontal root overflow')
})

test('the width guard rejects equally reduced client and scroll widths beyond the measured gutter', async ({ page }) => {
  await page.setContent('<!doctype html><div style="height:200vh"></div>')
  const layout = await measure(page)
  expect(layout.scrollHeight).toBeGreaterThan(layout.clientHeight)
  expect(widthIssue(layout), JSON.stringify(layout)).toBeNull()
  const clientWidth = layout.clientWidth - 1
  const reduced = { ...layout, clientWidth, scrollWidth: clientWidth }
  const issue = widthIssue(reduced)
  await record('shrink', { layout: reduced, issue })
  expect(issue).toBe('unexplained root gutter')
})

async function fit(page: Page, name: string, targets: Array<Locator>, scroll: 'root' | 'internal' = 'internal') {
  const layout = await measure(page)
  const root = [layout.clientWidth, layout.scrollWidth]
  const boxes = await Promise.all(targets.map(target => target.boundingBox()))
  await record(name, { root, layout, boxes })
  expect(widthIssue(layout), JSON.stringify(layout)).toBeNull()
  expect(layout.scrollHeight > layout.clientHeight).toBe(scroll === 'root')
  for (const box of boxes) {
    expect(box).not.toBeNull()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(layout.clientWidth)
  }
  if (layout.viewport.width === 390) {
    expect(layout.coarse).toBe(true)
    for (const box of boxes) {expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44)}
  }
}

for (const [width, height, touch] of [[1440, 900, false], [390, 844, true]] as const) {
  test.describe(`materials at ${width}`, () => {
    test.use({ viewport: { width, height }, isMobile: touch, hasTouch: touch })
    const activate = (target: Locator) => touch ? target.tap() : target.click()

    test('each specimen keeps its own surfaces, overlays, edits and five matching chart keys', async ({ page }) => {
      await page.goto('/theme')
      await activate(page.getByRole('button', { name: '中文' }))
      await expect(page.getByTestId('theme-page')).toHaveAttribute('lang', 'zh-CN')
      for (const colorScheme of modes) {
        await page.emulateMedia({ colorScheme })
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
        await expect(page.locator('body')).toHaveCSS('background-color', rgb(tokens.color[colorScheme].paper))
        await capture(page, `theme-${width}-${colorScheme}`, 'full')
      }
      const shadows = new Set<string>()
      for (const mode of modes) {
        const prefix = `theme-${width}-${mode}`
        const pane = page.getByTestId(`theme-${mode}`)
        const palette = pane.locator('h2 + div')
        const sheet = page.getByTestId(`theme-${mode}-worksheet`)
        const colors = tokens.color[mode]
        const button = (name: string) => pane.getByRole('button', { name, exact: true })
        await expect(pane).toHaveCSS('color-scheme', mode)
        for (const [name, fill] of Object.entries({ 画布: colors.paper, 工作面: colors.surface, 内嵌: colors.surface2, 按压: colors.surfacePressed })) {
          await expect(palette.getByText(name, { exact: true })).toHaveCSS('background-color', rgb(fill))
        }
        for (const [name, ink] of Object.entries({ 正文: colors.ink, 标签: colors.ink2, 辅助信息: colors.ink3 })) {
          await expect(palette.getByText(name, { exact: true })).toHaveCSS('color', rgb(ink))
        }
        const raised = async (target: Locator) => {
          await expect(target).toHaveCSS('background-color', rgb(colors.surface))
          await expect(target).not.toHaveCSS('box-shadow', 'none')
          shadows.add(await target.evaluate(el => getComputedStyle(el).boxShadow))
        }
        const card = sheet.locator(':scope > div')
        await raised(card)
        await expect(card).toHaveCSS('border-color', rgb(colors.hairline))
        await activate(button('查看差异'))
        await raised(page.getByRole('dialog'))
        await expectPresented(page.getByRole('dialog').getByRole('button', { name: '关闭' }))
        await capture(page, `${prefix}-diff`)
        await page.keyboard.press('Escape')
        await expect(button('查看差异')).toBeFocused()
        await activate(button('命令'))
        await expect(page.getByTestId('command-input')).toBeFocused()
        await activate(page.getByTestId('command-item').filter({ hasText: '终端' }))
        await expect(button('终端')).toBeVisible()
        await activate(button('终端'))
        await raised(page.getByRole('menu'))
        const diff = page.getByRole('menuitem', { name: '差异' })
        await expectPresented(diff)
        await capture(page, `${prefix}-menu`)
        await activate(diff)
        await expect(button('差异')).toBeVisible()

        const design = sheet.getByRole('combobox')
        const slider = sheet.getByRole('slider')
        const proofs = sheet.getByRole('checkbox')
        const notes = sheet.getByRole('tab', { name: '备注' })
        const rows = sheet.getByRole('row')
        await expect(rows).toHaveText(['飞鸟6', '苔藓4', '鸢尾7', '流云3', '沙丘5', '山蕨2'])
        await expect(proofs.locator('span').first()).toHaveCSS('border-color', rgb(colors.fieldEdge))
        await design.selectOption('苔藓')
        await slider.press('ArrowRight')
        await expect(slider).toBeFocused()
        await expect(slider).toHaveValue('5')
        await expect(slider).toHaveCSS('outline-color', rgb(colors.iris))
        await expect(slider).toHaveCSS('outline-width', '2px')
        await activate(proofs)
        await expect(proofs).toBeChecked()
        await fit(page, prefix, [design, slider, proofs, notes, ...await sheet.getByRole('radio').all()], 'root')
        const values = ['飞鸟7', '苔藓6', '鸢尾8', '流云4', '沙丘6', '山蕨3']
        const series = [colors.chart1, colors.chart2, colors.chart3, colors.chart4, colors.chart5, colors.chart6].map(rgb)
        for (const [name, mark] of [['柱状', 'rect'], ['折线', 'circle'], ['面积', 'circle'], ['饼图', 'path'], ['环形', 'path']]) {
          const choice = sheet.getByRole('radio', { name })
          await activate(choice)
          await expect(choice).toBeChecked()
          await expect(rows).toHaveText(values.map((text, i) => mark === 'rect' ? text : `${i + 1}${text}`))
          const marks = sheet.locator(`figure svg ${mark}`)
          expect(await marks.evaluateAll(nodes => nodes.map(el => getComputedStyle(el).fill))).toEqual(series)
          expect(await rows.locator('th span:first-child').evaluateAll(nodes => nodes.map(el => getComputedStyle(el).backgroundColor))).toEqual(series)
          await expect(sheet.locator('figure polygon')).toHaveCount(name === '面积' ? 1 : 0)
          if (mark === 'path') {
            const center = await marks.first().evaluate((el: SVGGeometryElement) => el.isPointInFill(new DOMPoint(101, 96)))
            expect(center).toBe(name === '饼图')
          }
          await capture(page, `${prefix}-${name}`, sheet)
        }
        await activate(notes)
        const title = sheet.getByLabel('图表标题')
        const note = sheet.getByRole('textbox', { name: '备注' })
        for (const field of [title, note]) {
          await expect(field).toHaveCSS('border-color', rgb(colors.hairline))
          await expect(field).toHaveCSS('border-width', '1px')
        }
        await title.fill('周末书展印张')
        await title.press('Tab')
        await expect(note).toBeFocused()
        await expect(note).toHaveCSS('outline-color', rgb(colors.iris))
        await note.fill('粗纹纸，隔夜晾干')
        await expect(title).toHaveCSS('background-color', rgb(colors.surface2))
        await expect(note).toHaveCSS('background-color', rgb(colors.surface))
        await capture(page, `${prefix}-notes`, sheet)
        await activate(sheet.getByRole('tab', { name: '图表' }))
        await expect(sheet.getByRole('table', { name: '周末书展印张' })).toBeVisible()
        await expect(slider).toHaveValue('5')
        await activate(notes)
        await expect(note).toHaveValue('粗纹纸，隔夜晾干')
      }
      expect(shadows.size).toBe(6)
      await record(`elevations-${width}`, [...shadows])
      await activate(page.getByRole('button', { name: 'English' }))
      for (const mode of modes) {
        const sheet = page.getByTestId(`theme-${mode}-worksheet`)
        await expect(sheet.getByRole('textbox', { name: 'Notes' })).toHaveValue('粗纹纸，隔夜晾干')
        await activate(sheet.getByRole('tab', { name: 'Chart' }))
        await expect(sheet.getByRole('radio', { name: 'Ring' })).toBeChecked()
        await expect(sheet.getByRole('row').nth(1)).toHaveText('2Moss6')
      }
    })
  })
}

test('a renamed workspace chat has room for its title and chosen model without losing a draft', async ({ page, baseURL }) => {
  const { sessions } = await ownerClient(page.context(), baseURL!)
  // A root chat can only be created before a workspace has project folders.
  const projects = mkdtempSync(join(e2eWorkspace, '.material-'))
  let id: string
  try {
    for (const entry of readdirSync(e2eWorkspace, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) {
        renameSync(join(e2eWorkspace, entry.name), join(projects, entry.name))
      }
    }
    const root = await sessions.create({ project: '.' })
    expect(root.project).toBe('.')
    id = root.id
  } finally {
    for (const name of readdirSync(projects)) {renameSync(join(projects, name), join(e2eWorkspace, name))}
    rmdirSync(projects)
  }
  const title = '周末书展 · 周六开馆前志愿者签到、服务台交接和各入口引导人员到岗安排，附雨天备用方案'
  await sessions.prompt(id, { text: '请核对早班集合安排。' })
  await expect.poll(async () => (await sessions.get(id)).view.resultId).toBeTruthy()
  await sessions.rename(id, title)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/s/${id}`)
  const heading = page.locator('main h1')
  const current = page.getByTestId('session-row').and(page.locator('[aria-current="page"]'))
  const model = page.getByTestId('model-button')
  const draft = page.getByTestId('composer-input')
  await expect(heading).toHaveText(title)
  await expect(current.getByTestId('session-project')).toHaveText('工作区')
  await draft.fill('保留到确认以后')
  await model.click()
  await page.getByRole('option', { name: /GPT 6\.2 Astra/ }).click()
  await expect(model).toHaveText('GPT 6.2 Astra · lab')
  await expect(draft).toBeFocused()
  for (const label of [heading, model.getByText('GPT 6.2 Astra · lab', { exact: true })]) {
    const size = await label.evaluate(el => [el.clientWidth, el.clientHeight, el.scrollWidth, el.scrollHeight])
    expect(size.slice(0, 2)).toEqual(size.slice(2))
    await record(label === heading ? 'title' : 'model', { size })
  }
  for (const colorScheme of modes) {
    await page.emulateMedia({ colorScheme })
    const colors = tokens.color[colorScheme]
    await expect(current).toHaveCSS('background-color', rgb(colors.surface))
    await expect(current).toHaveCSS('border-left-width', '0px')
    await expect(page.getByTestId('session-search')).toHaveCSS('border-color', rgb(colors.hairline))
    await expect(page.getByTestId('composer')).toHaveCSS('border-color', rgb(colors.hairline))
    await expect(page.getByTestId('composer')).not.toHaveCSS('box-shadow', 'none')
    await expectChatSurface(page, colorScheme)
    await expectPresented(current)
    await expectPresented(model)
    await fit(page, `workspace-${colorScheme}`, [heading, model, current])
    await capture(page, `workspace-1440-${colorScheme}`)
  }
  await model.click()
  await page.getByRole('option', { name: 'Fake 1 fake' }).click()
  await expect(model).toHaveText('Fake 1 · fake')
  await page.setViewportSize({ width: 768, height: 900 })
  const trigger = page.getByTestId('sessions-trigger')
  await trigger.click()
  await expect(current.getByTestId('session-project')).toHaveText('工作区')
  const close = page.getByTestId('sessions-close')
  await expectPresented(current)
  await expectPresented(close)
  await fit(page, 'workspace-768', [current, close])
  await capture(page, 'workspace-768')
  await close.click()
  await expect(trigger).toBeFocused()
  await expect(draft).toHaveValue('保留到确认以后')
})
