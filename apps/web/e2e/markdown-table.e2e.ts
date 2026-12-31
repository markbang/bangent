import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { capture, expectPresented } from './capture'
import { ownerClient } from './owner-client'

type Turn = { user: string; reply: string }
type Rows = Array<Array<string>>

const line = (cells: Array<string>) => `|${cells.join('|')}|`

function markdown(rows: Rows) {
  return [line(rows[0]), line(rows[0].map(() => '---')), ...rows.slice(1).map(line)].join('\n')
}

async function openReplies(page: Page, origin: string, turns: Array<Turn>) {
  const { id } = await (await ownerClient(page.context(), origin)).sessions.create({ project: 'app' })
  await page.route(`**/api/sessions/${id}?compact=1&openui=2&collections=1`, async route => {
    const response = await route.fetch()
    const json = await response.json()
    json.view.messages = turns.flatMap(({ user, reply }, index) => [
      { role: 'user', content: user, timestamp: index * 2 + 1 },
      { role: 'assistant', content: [{ type: 'text', text: reply }], stopReason: 'stop', timestamp: index * 2 + 2 },
    ])
    await route.fulfill({ response, json })
  })
  await page.goto(`/s/${id}`)
  const thread = page.getByTestId('transcript-scroll')
  await expect(thread.getByTestId('assistant-text')).toHaveCount(turns.length)
  await expect(thread).toHaveAttribute('aria-busy', 'false')
  expect(await thread.getByTestId('user-message').allTextContents()).toEqual(turns.map(turn => turn.user))
  await page.evaluate(async () => { await document.fonts.ready })
  return thread.getByTestId('assistant-text').getByRole('table')
}

async function measure(table: Locator) {
  return table.evaluate((el: HTMLTableElement) => {
    const root = document.documentElement
    const port = el.parentElement!
    const rows = Array.from(el.rows, row => Array.from(row.cells, cell => {
      const range = document.createRange()
      range.selectNodeContents(cell)
      const rects = Array.from(range.getClientRects())
      const box = cell.getBoundingClientRect()
      const style = getComputedStyle(cell)
      // Fallback glyphs can create several text fragments on the same line.
      const lineHeight = Number.parseFloat(style.lineHeight)
      const lines = new Set(rects.map(r => Math.floor((r.top + r.height / 2 - box.top) / lineHeight)))
      return {
        text: cell.innerText, lines: lines.size, numeric: style.fontVariantNumeric, size: Number.parseFloat(style.fontSize),
        fits: lineHeight > 0 && rects.every(r => r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom),
        hit: cell.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
      }
    }))
    return {
      rows, root: { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth },
      port: { scrollWidth: port.scrollWidth, clientWidth: port.clientWidth, left: port.scrollLeft, overflow: getComputedStyle(port).overflowX },
    }
  })
}

function checkCells(data: Awaited<ReturnType<typeof measure>>, expected: Rows) {
  expect(data.rows.map(row => row.map(cell => cell.text))).toEqual(expected)
  expect(data.root.scrollWidth).toBe(data.root.clientWidth)
  const cells = data.rows.flat()
  expect(cells.filter(cell => cell.text.length <= 11 && cell.lines !== 1)).toEqual([])
  expect(cells.filter(cell => /\d/.test(cell.text) && !cell.numeric.includes('tabular-nums'))).toEqual([])
  expect(cells.filter(cell => !cell.fits || cell.lines === 0 || cell.size < 15)).toEqual([])
}

const note = '校对完样张后，先确认装订线和封面朝向，再把纸张规格、印刷数量、色号和实际使用的油墨批次分别记入交接本，方便下一班核对。'
const jobs = [['开工', '交接记录', '进度'], ['06:25', note, '待印'], ['17:45', '先印两张样稿，留一张做对照。', '🟢 已核']]
const shifts = [['任务', '班次', '备注'], ['排版', '06:25–07:55', note], ['校对', '18:05–19:30', '补录纸张批号。']]
const wide = [Array.from({ length: 14 }, (_, i) => `机台${i + 1}`), Array.from({ length: 14 }, (_, i) => `${i + 10}:15`)]

async function checkWide(table: Locator) {
  const port = table.locator('..')
  await port.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const before = await measure(table)
  checkCells(before, wide)
  expect(before.port.overflow).toBe('auto')
  expect(before.port.left).toBe(0)
  expect(before.port.scrollWidth).toBeGreaterThan(before.port.clientWidth)
  const last = table.getByRole('cell').last()
  await expect(last).not.toBeInViewport()
  await port.evaluate(el => el.scrollTo({ left: el.scrollWidth, behavior: 'instant' }))
  await expectPresented(last)
  const after = await measure(table)
  expect(after.port.left).toBeGreaterThan(0)
  expect(Math.abs(after.port.left + after.port.clientWidth - after.port.scrollWidth)).toBeLessThanOrEqual(1)
  expect(after.root.scrollWidth).toBe(after.root.clientWidth)
  return { before, after }
}

type Point = { phase: string; users: Array<string>; replies: Array<string>; tables: Array<{ label: string | null; rows: Rows }> }

async function fingerprint(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return { sha256: Buffer.from(digest).toString('hex'), lines: text.split('\n').length }
}

// A visible transcript is not Markdown source. Only the captured TSV slot gets table syntax.
async function replay(page: Page, origin: string, file: string, name: string) {
  const dir = process.env.CHAT_UI_SCREENSHOT_DIR
  if (!dir) {throw new Error('Set CHAT_UI_SCREENSHOT_DIR for transcript evidence')}
  const raw = await readFile(file, 'utf8')
  const { turns, points }: { turns: Array<Turn>; points: Array<Point> } = JSON.parse(raw)
  expect(turns).toHaveLength(2)
  const read = (phase: string) => {
    const point = points.find(p => p.phase === phase && p.replies.length === turns.length)!
    expect(point.users).toEqual(turns.map(turn => turn.user))
    expect(point.replies).toEqual(turns.map(turn => turn.reply))
    return point.tables.find(table => table.label === null)!.rows
  }
  const rows = read('answer')
  expect(rows).toEqual(read('history'))
  expect(rows.map(row => row.length)).toEqual(Array(9).fill(3))
  const slot = rows.map(row => row.join('\t')).join('\n')
  const parts = turns[1].reply.split(slot)
  expect(parts).toHaveLength(2)
  const reply = parts.join(`\n${markdown(rows)}\n`)
  const table = await openReplies(page, origin, [turns[0], { user: turns[1].user, reply }])
  await expect(table).toHaveCount(1)
  const visible = await page.getByTestId('assistant-text').evaluateAll(answers => answers.map(answer => {
    const blocks = Array.from(answer.children)
    return blocks.map((block, i) => {
      const grid = block.querySelector('table')
      const separator = i === 0 ? '' : grid || blocks[i - 1].querySelector('table') ? '\n' : '\n\n'
      return separator + (grid?.innerText ?? block.textContent)
    }).join('')
  }))
  expect(visible).toEqual(turns.map(turn => turn.reply))
  await table.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await expectPresented(table)
  const data = await measure(table)
  const actual = data.rows.map(row => row.map(cell => cell.text))
  const users = await page.getByTestId('user-message').allTextContents()
  const evidence = {
    viewport: await page.evaluate(() => ({
      width: innerWidth, height: innerHeight, coarse: matchMedia('(pointer: coarse)').matches,
      scheme: getComputedStyle(document.documentElement).colorScheme,
    })),
    capture: await fingerprint(raw), turns: await Promise.all(turns.flatMap(t => [fingerprint(t.user), fingerprint(t.reply)])),
    rendered: await Promise.all(visible.flatMap((text, i) => [fingerprint(users[i]), fingerprint(text)])),
    inputTable: await fingerprint(JSON.stringify(rows)),
    renderedTable: await fingerprint(JSON.stringify(actual)), tsv: await fingerprint(slot),
    ...data, box: await table.boundingBox(), scrollTop: await page.getByTestId('transcript-scroll').evaluate(el => el.scrollTop),
  }
  await capture(page, name)
  await writeFile(`${dir}/${name}.json`, JSON.stringify(evidence, null, 2))
  checkCells(data, rows)
  expect(data.port.scrollWidth).toBe(data.port.clientWidth)
  expect(data.rows.flat().every(cell => cell.hit)).toBe(true)
  if (data.root.clientWidth === 390) {expect(data.rows.flat().some(cell => cell.lines > 1)).toBe(true)}
}

test('a formatted answer keeps table alignment, task markers and literal code on a phone', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const code = 'const label = "<button>复制</button>"'
  const reply = [
    '# 发布检查', '## 速度', '|项目|状态|耗时|\n|:---|:---:|---:|\n|首屏|正常|1.92 s|',
    '- [x] 复测\n- 普通备注', '---', `\`\`\`ts\n${code}\n\`\`\``,
  ].join('\n\n')
  const table = await openReplies(page, baseURL!, [{ user: '检查结果？', reply }])
  for (const role of ['columnheader', 'cell'] as const) {
    await expect(table.getByRole(role).nth(1)).toHaveCSS('text-align', 'center')
    await expect(table.getByRole(role).last()).toHaveCSS('text-align', 'right')
  }
  const answer = page.getByTestId('assistant-text')
  await expect(answer.getByRole('checkbox')).toBeChecked()
  await expect(answer.getByRole('listitem').first()).toHaveCSS('list-style-type', 'none')
  await expect(answer.getByRole('listitem').last()).toHaveCSS('list-style-type', 'disc')
  const rule = answer.getByRole('separator')
  expect(await rule.evaluate(el => el.clientWidth)).toBe(await answer.evaluate(el => el.clientWidth))
  const snippet = answer.locator('pre code')
  const keyword = snippet.getByText('const', { exact: true })
  await expect(keyword).toBeVisible()
  await expect(keyword).not.toHaveCSS('color', await snippet.evaluate(el => getComputedStyle(el).color))
  expect(await snippet.textContent()).toBe(code)
  await expect(snippet.getByRole('button')).toHaveCount(0)
})

for (const touch of [true, false]) {
  const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }
  for (const colorScheme of ['light', 'dark'] as const) {
    const name = `markdown-table-${viewport.width}-${colorScheme}`
    test.describe(name, () => {
      test.use({ locale: 'zh-CN', viewport, isMobile: touch, hasTouch: touch, colorScheme })
      test.beforeEach(async ({ page }) => {
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch)
      })
      test('short values stay together, prose wraps and wide replies scroll locally', async ({ page, baseURL }) => {
        const reply = [jobs, shifts, wide].map(markdown).join('\n\n')
        const tables = await openReplies(page, baseURL!, [{ user: '印刷室交班记录和机台排班', reply }])
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
        await expect(tables).toHaveCount(3)
        const ordinary = []
        for (const [index, rows] of [jobs, shifts].entries()) {
          const data = await measure(tables.nth(index))
          ordinary.push(data)
          checkCells(data, rows)
          expect(data.port.scrollWidth).toBe(data.port.clientWidth)
          expect(data.rows.flat().find(cell => cell.text === note)?.lines).toBeGreaterThan(1)
        }
        const scrolling = await checkWide(tables.last())
        const dir = process.env.CHAT_UI_SCREENSHOT_DIR
        if (dir) {await writeFile(`${dir}/${name}-synthetic.json`, JSON.stringify({ ordinary, scrolling }, null, 2))}
      })
      const file = process.env.CHAT_UI_TABLE_CAPTURE
      if (file) {
        test('replay a captured table in its conversation', async ({ page, baseURL }) => {
          await replay(page, baseURL!, file, name)
          await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
        })
      }
    })
  }
}
