import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { createClient, csrfCookie, csrfHeader, parseCursor } from '@bangent/sdk'
import { ownerState } from './owner'

const origin = 'http://127.0.0.1:3100'

async function ownerApi(page: Page) {
  const cookies = await page.context().cookies(origin)
  return createClient({ baseUrl: origin, fetch: (input, init) => {
    const headers = new Headers(init.headers)
    headers.set('cookie', cookies.map(({ name, value }) => `${name}=${value}`).join('; '))
    headers.set('origin', origin)
    headers.set(csrfHeader, cookies.find(({ name }) => name === csrfCookie)?.value ?? '')
    return fetch(input, { ...init, headers })
  } }).sessions
}

async function turn(api: Awaited<ReturnType<typeof ownerApi>>, id: string, text: string) {
  await api.prompt(id, { text })
  await expect.poll(async () => {
    const { view } = await api.get(id, { compact: true })
    return !view.running && view.messages.at(-1)?.role === 'assistant'
      && view.messages.some((entry) => entry.role === 'user' && (typeof entry.content === 'string' ? entry.content === text : entry.content.some((part) => part.type === 'text' && part.text === text)))
  }, { timeout: 30_000 }).toBe(true)
}

async function open(page: Page, id: string) {
  await page.goto(`/s/${id}`)
  await expect(page.getByTestId('session-actions')).toBeVisible()
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
}

async function exportAction(page: Page, label = 'Download Markdown') {
  await page.getByTestId('session-actions').click()
  await page.getByRole('menuitem', { name: label, exact: true }).click()
}

async function download(page: Page, label?: string) {
  const pending = page.waitForEvent('download')
  await exportAction(page, label)
  const file = await pending
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), 'utf8') }
}

async function shot(page: Page, name: string) {
  const dir = process.env.R8_SHOT_DIR
  if (!dir) {return}
  mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: join(dir, `${name}.png`) })
}

async function longHistory(page: Page) {
  const api = await ownerApi(page)
  const { id } = await api.create({ project: 'app' })
  await api.rename(id, 'Release notebook')
  await turn(api, id, 'Archive marker: Lighthouse first; Lighthouse second. 早期记录。')
  await turn(api, id, '[[echo]] Verify the release notes.\n\n```ts\nconst ready = true\n```\n\nBearer synthetic-token-12345 http://10.1.2.3/private /home/example/private.txt')
  await turn(api, id, '[[bash: printf raw-tool%s payload-marker]]')
  for (const n of [1, 2, 3, 4, 5]) {await turn(api, id, `Release entry ${n} / 发布条目 ${n}\n\n${'filler line '.repeat(13_500)}`)}
  const snapshot = await api.get(id, { compact: true })
  expect(parseCursor(snapshot.history.before ?? '')?.seq).toBeGreaterThan(2)
  return { id, api, snapshot }
}

test('exports and copies the complete long history, with precise older matches in both locales', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const { id, api, snapshot } = await longHistory(page)
  const first = (await api.search(id, { query: 'Lighthouse' })).hits[0]
  expect(first.messageIndex).toBeLessThan(parseCursor(snapshot.history.before ?? '')?.seq ?? 0)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page, id)
  await page.getByTestId('transcript-search-trigger').click()
  const input = page.getByTestId('transcript-search-input')
  await input.fill('Lighthouse')
  await expect(page.getByTestId('transcript-search-count')).toHaveText(/^0 \/ [1-9]\d*$/)
  await expect(page.getByTestId('transcript-search-status')).toBeEmpty()
  await page.getByTestId('transcript-search-next').click()
  const match = page.getByTestId('history-location').getByTestId('search-match')
  await expect(match).toHaveText('Lighthouse')
  await expect(page.getByTestId('history-location').getByTestId('user-message')).toHaveAttribute('data-turn', `m${first.messageIndex}`)
  await expect.poll(() => match.evaluate((el) => el.nextSibling?.textContent?.slice(0, 7))).toBe(' first;')
  await page.getByTestId('transcript-search-next').click()
  await expect.poll(() => match.evaluate((el) => el.nextSibling?.textContent?.slice(0, 8))).toBe(' second.')
  await shot(page, 'desktop-en-light-old-match')
  await input.press('Escape')

  const reads: Array<URL> = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (request.method() === 'GET' && [`/api/sessions/${id}`, `/api/sessions/${id}/history`].includes(url.pathname)) {reads.push(url)}
  })
  const file = await download(page)
  expect(file.name).toBe('release-notebook.md')
  const ordered = ['Archive marker:', 'Verify the release notes.', '**Tools**', ...[1, 2, 3, 4, 5].map((n) => `Release entry ${n}`)]
  let at = -1
  for (const marker of ordered) {
    const next = file.text.indexOf(marker, at + 1)
    expect(next, marker).toBeGreaterThan(at)
    at = next
  }
  expect(file.text).toContain('```ts\nconst ready = true\n```')
  expect(file.text).toContain('Bearer [redacted] [redacted-url] [redacted-path]')
  for (const excluded of ['synthetic-token-12345', '10.1.2.3', '/home/example']) {expect(file.text.includes(excluded), excluded).toBe(false)}
  expect(file.text).toContain('Tool said: raw-toolpayload-marker')
  expect(file.text.match(/raw-toolpayload-marker/g)).toHaveLength(1)
  expect(reads[0].pathname).toBe(`/api/sessions/${id}`)
  expect(reads.slice(1).length).toBeGreaterThan(1)
  expect(reads.slice(1).every((url) => url.pathname.endsWith('/history') && url.searchParams.get('compact') === '1' && url.searchParams.get('traceEpoch') === snapshot.traceEpoch)).toBe(true)
  const routeSequence = reads.map((url) => `${url.pathname}${url.search}`)
  reads.length = 0
  await exportAction(page, 'Copy Markdown')
  await expect(page.getByTestId('export-feedback')).toHaveText('Copied Markdown')
  expect(reads.map((url) => `${url.pathname}${url.search}`)).toEqual(routeSequence)
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(file.text)
  await shot(page, 'desktop-en-light-export-complete')

  const mobile = await browser.newContext({
    baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    locale: 'zh-CN', colorScheme: 'dark', storageState: ownerState,
  })
  try {
    const narrow = await mobile.newPage()
    await open(narrow, id)
    await expect(narrow.locator('html')).toHaveAttribute('lang', 'zh-CN')
    await expect(narrow.locator('html')).toHaveCSS('color-scheme', 'dark')
    await narrow.getByTestId('transcript-search-trigger').click()
    await narrow.getByTestId('transcript-search-input').fill('Lighthouse')
    await expect(narrow.getByTestId('transcript-search-count')).toHaveText(/^0 \/ [1-9]\d*$/)
    await expect(narrow.getByTestId('transcript-search-status')).toBeEmpty()
    await narrow.getByTestId('transcript-search-next').click()
    await expect(narrow.getByTestId('history-location').getByTestId('search-match')).toHaveText('Lighthouse')
    await shot(narrow, 'mobile-zh-dark-old-match')
    await narrow.getByTestId('transcript-search-close').click()
    const result = await download(narrow, '下载 Markdown')
    await expect(narrow.getByTestId('export-feedback')).toHaveText('已开始下载 Markdown')
    expect(result.name).toBe(file.name)
    expect(result.text).toContain('## 你')
    expect(result.text).toContain('Archive marker:')
    expect(result.text).toContain('Release entry 5')
    expect(result.text).not.toContain('synthetic-token-12345')
    expect(await narrow.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await shot(narrow, 'mobile-zh-dark-export-complete')
  } finally {
    await mobile.close()
  }
})

test('streams new replies and downloads the full transcript without AbortSignal.any', async ({ page }) => {
  test.setTimeout(120_000)
  const { id, api, snapshot } = await longHistory(page)
  await page.addInitScript(() => { Reflect.deleteProperty(AbortSignal, 'any') })
  await open(page, id)
  expect(await page.evaluate(() => typeof AbortSignal.any)).toBe('undefined')
  const marker = 'Compatibility stream marker'
  await turn(api, id, marker)
  await expect(page.getByTestId('assistant-text').filter({ hasText: `ack: ${marker}` })).toBeVisible()
  expect(snapshot.view.messages.some((message) => JSON.stringify(message).includes('Archive marker:'))).toBe(false)
  const file = await download(page)
  expect(file.name).toBe('release-notebook.md')
  expect(file.text).toContain('Archive marker: Lighthouse first; Lighthouse second. 早期记录。')
  expect(file.text).toContain(`ack: ${marker}`)

  const disconnected = page.waitForEvent('requestfailed', (request) => new URL(request.url()).pathname === `/api/sessions/${id}/events`)
  await page.getByTestId('new-chat').click()
  await expect(page.getByTestId('empty-state')).toBeVisible()
  await disconnected
})

test('prevents late export side effects after failure, cancellation, real replacement, and a session switch', async ({ page }) => {
  test.setTimeout(120_000)
  const { id, api, snapshot } = await longHistory(page)
  await page.addInitScript(() => { Reflect.deleteProperty(AbortSignal, 'any') })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page, id)
  await page.evaluate(() => navigator.clipboard.writeText('clipboard sentinel'))
  const output: Array<string> = []
  page.on('download', (file) => output.push(file.suggestedFilename()))
  const status = page.getByTestId('export-feedback')
  const historyRoute = `**/api/sessions/${id}/history?*`
  await page.route(historyRoute, (route) => route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Test failure' } } }), { times: 1 })
  await exportAction(page)
  await expect(status).toHaveText('Could not export the full history.')

  const holdHistory = async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const requestFinished = Promise.withResolvers<void>()
    await page.route(historyRoute, async (route) => {
      started.resolve()
      await release.promise
      await route.continue().catch(() => {})
      requestFinished.resolve()
    }, { times: 1 })
    return { started: started.promise, release: release.resolve, finished: requestFinished.promise }
  }

  const cancellation = await holdHistory()
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await cancellation.started
  await expect(status).toHaveText('Preparing Markdown…')
  await exportAction(page, 'Copy Markdown')
  await expect(status).toHaveText('Preparing Markdown…')
  const draft = page.getByTestId('composer-input')
  await draft.fill('Keep this draft')
  const thread = page.getByTestId('transcript-scroll')
  await thread.hover()
  await page.mouse.wheel(0, -800)
  await expect(page.getByTestId('jump-to-latest')).toBeVisible()
  const position = await thread.evaluate((el) => el.scrollTop)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(status).toHaveText('Export cancelled')
  cancellation.release()
  await cancellation.finished
  await expect(draft).toHaveValue('Keep this draft')
  expect(await thread.evaluate((el) => el.scrollTop)).toBe(position)
  expect(output).toEqual([])
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('clipboard sentinel')

  const replacement = await holdHistory()
  await exportAction(page, 'Copy Markdown')
  await replacement.started
  await api.bash(id, 'printf round8-replaced')
  await expect.poll(async () => (await api.get(id)).traceEpoch).not.toBe(snapshot.traceEpoch)
  const oldRead = api.history(id, snapshot.history.before ?? '', { compact: true, traceEpoch: snapshot.traceEpoch })
  expect(await oldRead.catch((error: unknown) => error)).toHaveProperty('status', 409)
  replacement.release()
  await replacement.finished
  await expect(status).toHaveText('History changed. Retry to export the current version.')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('clipboard sentinel')

  const switching = await holdHistory()
  await exportAction(page)
  await switching.started
  await page.getByTestId('new-chat').click()
  await expect(page.getByTestId('empty-state')).toBeVisible()
  switching.release()
  await switching.finished
  await expect(status).toHaveCount(0)
  expect(output).toEqual([])
})

test('downloads verified empty and single-page sessions independently and reports clipboard denial', async ({ page }) => {
  const api = await ownerApi(page)
  const one = await api.create({ project: 'app' })
  const empty = await api.create({ project: 'app' })
  await api.rename(one.id, 'Single version')
  await api.rename(empty.id, 'Empty version')
  await turn(api, one.id, 'Single saved message')
  const emptySnapshot = await api.get(empty.id, { compact: true })
  expect(emptySnapshot.traceEpoch).toBeTruthy()
  expect(emptySnapshot.history.before).toBeNull()
  expect(emptySnapshot.view.messages).toHaveLength(0)
  const oneSnapshot = await api.get(one.id, { compact: true })
  expect(oneSnapshot.traceEpoch).not.toBe(emptySnapshot.traceEpoch)
  expect(oneSnapshot.history.before).toBeNull()
  const historyRequests: Array<string> = []
  page.on('request', (request) => {if (new URL(request.url()).pathname.endsWith('/history')) {historyRequests.push(request.url())}})
  await open(page, one.id)
  expect(await download(page)).toEqual({ name: 'single-version.md', text: '# Single version\n\n## You\n\nSingle saved message\n\n## Assistant\n\nack: Single saved message\n' })
  await open(page, empty.id)
  expect(await download(page)).toEqual({ name: 'empty-version.md', text: '# Empty version\n' })
  expect(historyRequests).toEqual([])
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) } })
  })
  await exportAction(page, 'Copy Markdown')
  await expect(page.getByTestId('export-feedback')).toHaveText('Could not access the clipboard. Try downloading instead.')
})

test('lets dense search continue to the next result batch without calling the first batch complete', async ({ page }) => {
  const api = await ownerApi(page)
  const { id } = await api.create({ project: 'app' })
  await turn(api, id, `${'Sparrow early. '.repeat(256)}Sparrow late.`)
  await open(page, id)
  await page.getByTestId('transcript-search-trigger').click()
  await page.getByTestId('transcript-search-input').fill('Sparrow')
  const status = page.getByTestId('transcript-search-status')
  const count = page.getByTestId('transcript-search-count')
  await expect(status).toHaveText('Showing this batch of matches.')
  await expect(count).toHaveText('0 / 256')
  await page.getByRole('button', { name: 'Continue search' }).click()
  await expect(status).toHaveText('Final batch of matches.')
  await expect(count).toHaveText(/^0 \/ [1-9]\d*$/)
  await page.getByTestId('transcript-search-next').click()
  const match = page.getByTestId('history-location').getByTestId('search-match')
  await expect(match).toHaveText('Sparrow')
  await expect.poll(() => match.evaluate((el) => el.nextSibling?.textContent)).toBe(' late.')
})
