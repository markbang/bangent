import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { JSHandle, Page } from '@playwright/test'
import { createClient, parseCursor } from '@bangent/sdk'

import { e2eOwner } from './owner'
import { loginOwner, ownerClient, ownerHeaders } from './owner-client'
import { checkHome, checkLogin, watchReadingEntry } from './reading-entry-probe'
import { reloadEvidence } from './reading-entry-proof'
import type { Loss } from './reading-entry-proof'

async function fixture(page: Page, origin: string) {
  const api = (await ownerClient(page.context(), origin)).sessions
  const create = async (title: string) => {
    const { id } = await api.create({ project: 'app' })
    await api.rename(id, title)
    return id
  }
  const turn = async (id: string, text: string) => {
    const sent = Date.now()
    await api.prompt(id, { text })
    await expect.poll(async () => {
      const { view } = await api.get(id, { compact: true })
      return !view.running && view.messages.at(-1)?.role === 'assistant' && (view.messages.at(-1)?.timestamp ?? 0) >= sent
    }, { timeout: 30_000 }).toBe(true)
  }
  return { api, create, turn }
}

type TouchStage = 'w12' | 'w40' | 'poll' | 'done'
type TouchProbe = JSHandle<{ record?: (stage: TouchStage, user: Element | undefined, offset: number) => void }>

function thread(page: Page) {
  const port = page.getByTestId('transcript-scroll')
  const users = port.getByTestId('user-message')
  const jump = page.getByTestId('jump-to-latest')
  const reads: Array<URL> = []
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (req.method() === 'GET' && url.pathname.endsWith('/history')) {reads.push(url)}
  })
  const read = (probe?: TouchProbe, stage: TouchStage = 'poll') => port.evaluate((node, observation) => {
    const top = node.getBoundingClientRect().top
    const user = Array.from(node.querySelectorAll('[data-testid="user-message"]')).find((el) => {
      const rect = el.getBoundingClientRect()
      return rect.bottom > top && rect.top < top + node.clientHeight
    })
    const position = {
      id: user?.getAttribute('data-turn'), marker: user?.textContent?.slice(0, 32),
      offset: Math.round((user?.getBoundingClientRect().top ?? top) - top),
      gap: Math.round(node.scrollHeight - node.clientHeight - node.scrollTop),
      height: node.scrollHeight, viewport: node.clientHeight,
    }
    observation?.probe.record?.(observation.stage, user, position.offset)
    return position
  }, probe ? { probe, stage } : undefined)
  const tail = () => expect.poll(async () => (await read()).gap).toBeLessThanOrEqual(2)
  const same = async (saved: Awaited<ReturnType<typeof read>>, label: string, soft = false, probe?: TouchProbe) => {
    const identity = (position: typeof saved) => probe
      ? { idMatches: position.id === saved.id, markerMatches: position.marker === saved.marker }
      : { id: position.id, marker: position.marker }
    const check = async () => {
      const found = await read(probe)
      return { ...identity(found), offsetWithinTwoPixels: Math.abs(saved.offset - found.offset) <= 2 }
    }
    const expected = { ...identity(saved), offsetWithinTwoPixels: true }
    if (soft) {await expect.soft.poll(check, { message: label }).toEqual(expected)}
    else {await expect.poll(check, { message: label }).toEqual(expected)}
    const viewport = await read(probe, 'done')
    await test.info().attach(label, { contentType: 'application/json', body: JSON.stringify({ saved, viewport, historyReads: reads.length }) })
  }
  const offTail = async () => {
    await port.hover()
    await page.mouse.wheel(0, -1120)
    await expect(jump).toBeVisible()
    await expect.poll(async () => (await read()).gap).toBeGreaterThan(500)
    const position = await read()
    expect(position.id).toBeTruthy()
    return position
  }
  const ready = async (id: string, marker: string) => {
    await page.waitForURL(`**/s/${id}`)
    await expect(page.getByTestId('session-actions')).toBeVisible()
    await expect(users.filter({ hasText: marker })).toHaveCount(1)
  }
  const select = (title: string) => page.getByTestId('session-row').filter({ hasText: title }).click()
  const top = () => port.evaluate((node) => { node.scrollTop = 0 })
  /** The history reads once none has started for half a second: reading ahead has stopped by itself. */
  const settled = async () => {
    let last = -1
    await expect.poll(() => {
      const unchanged = reads.length === last
      last = reads.length
      return unchanged
    }, { intervals: [500] }).toBe(true)
    return reads.length
  }
  /** A held response splits a visit in two: waiting must already show the right spot, not just settle there later. */
  const cachedReturn = async (id: string, title: string, saved: Awaited<ReturnType<typeof read>>) => {
    const release = Promise.withResolvers<void>()
    await page.route(`**/sessions/${id}?compact=1&openui=2&collections=1`, async (route) => {
      await release.promise
      await route.continue()
    }, { times: 1 })
    try {
      await select(title)
      await expect(users.first()).toBeVisible()
      await expect(page.locator('main')).toHaveAttribute('aria-busy', 'true')
      const first = await read()
      expect.soft(first.id, `first cached row of ${title}`).toBe(saved.id)
      expect.soft(Math.abs(first.offset - saved.offset)).toBeLessThanOrEqual(2)
      await expect.soft(jump).toBeVisible()
    } finally {release.resolve()}
  }
  return { port, users, jump, reads, read, tail, same, offTail, ready, select, top, settled, cachedReturn }
}

const line = 'A quiet line for a stable viewport measurement. '
const requestBefore = (url: URL | undefined) => parseCursor(url?.searchParams.get('before') ?? '')?.seq
const requestAfter = (url: URL | undefined) => parseCursor(url?.searchParams.get('after') ?? '')?.seq
const shot = async (page: Page, name: string) => {
  const dir = process.env.R9_SHOT_DIR
  if (dir) {await page.screenshot({ path: join(dir, `${name}.png`) })}
}

// This scenario also runs on the pre-feature checkout: soft assertions diagnose all three missing transitions.
test('returns to an ordinary position across reopen, a session switch, and browser reload without a history read', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000)
  const { api, create, turn } = await fixture(page, baseURL!)
  const alpha = await create('Reading position alpha')
  const beta = await create('Reading position beta')
  for (let i = 0; i < 15; i++) {await turn(alpha, `${i === 0 ? 'TemporaryLighthouse' : 'QuietAlpha'}-${i} ${line.repeat(8)}`)}
  await turn(beta, 'Independent beta')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const ui = thread(page)
  await page.goto(`/s/${alpha}`)
  await ui.ready(alpha, 'QuietAlpha-14')
  await ui.tail()
  const initial = await ui.read()
  expect(initial.height).toBeGreaterThan(initial.viewport * 3)
  expect((await api.get(alpha, { compact: true })).history.before).toBeNull()

  const target = await ui.offTail()
  await shot(page, 'reading-before-reopen')
  await page.getByTestId('new-chat').click()
  await expect(page.getByTestId('empty-state')).toBeVisible()
  await ui.select('Reading position alpha')
  await ui.ready(alpha, 'QuietAlpha-14')
  await ui.same(target, 'reopen after New chat', true)
  const switchedFrom = (await ui.read()).gap <= 64 ? await ui.offTail() : await ui.read()
  await ui.select('Reading position beta')
  await ui.ready(beta, 'Independent beta')
  await ui.tail()
  await ui.cachedReturn(alpha, 'Reading position alpha', switchedFrom)
  await ui.ready(alpha, 'QuietAlpha-14')
  await ui.same(switchedFrom, 'A → B → A', true)
  const reloadedFrom = (await ui.read()).gap <= 64 ? await ui.offTail() : await ui.read()
  await page.reload()
  await ui.ready(alpha, 'QuietAlpha-14')
  await ui.same(reloadedFrom, 'browser reload', true)
  expect(ui.reads).toHaveLength(0)
  await shot(page, 'reading-after-reload')
  if (test.info().errors.length) {return}

  const storage = () => page.evaluate(() => Object.entries(localStorage).sort(([a], [b]) => a.localeCompare(b)))
  // Let the scroll-triggered local write settle before opening the separate, temporary result view.
  await expect.poll(storage).not.toEqual([])
  const saved = await storage()
  const beforeSearch = await ui.read()
  await page.getByTestId('transcript-search-trigger').click()
  const search = page.getByTestId('transcript-search-input')
  await search.fill('TemporaryLighthouse')
  await expect(page.getByTestId('transcript-search-count')).toHaveText(/^0 \/ [1-9]/)
  await page.getByTestId('transcript-search-next').click()
  await expect(page.getByTestId('history-location').getByTestId('search-match')).toHaveText('TemporaryLighthouse')
  expect(await storage()).toEqual(saved)
  expect(JSON.stringify(saved)).not.toContain('QuietAlpha')
  expect(JSON.stringify(saved)).not.toContain('TemporaryLighthouse')
  await search.press('Escape')
  await expect(page.getByTestId('history-location')).toHaveCount(0)
  await ui.same(beforeSearch, 'return from temporary search')

  await turn(alpha, 'A real append during locked reading')
  await expect(page.getByTestId('assistant-text').filter({ hasText: 'A real append during locked reading' })).toHaveCount(1)
  await ui.same(beforeSearch, 'locked after an SSE append')

  await api.prompt(alpha, { text: 'Still generating [[slow]]' })
  await expect(ui.jump).toHaveAttribute('data-streaming', 'true')
  await ui.select('Reading position beta')
  await ui.ready(beta, 'Independent beta')
  await ui.cachedReturn(alpha, 'Reading position alpha', beforeSearch)
  await ui.ready(alpha, 'Still generating')
  await expect(ui.jump).toHaveAttribute('data-streaming', 'true')
  await ui.same(beforeSearch, 'back while still generating')
  await page.getByTestId('stop-button').click()
  await expect(page.getByTestId('stop-button')).toHaveCount(0)
  await ui.jump.click()
  await ui.tail()
  await turn(alpha, 'A real append while following')
  await expect(page.getByTestId('assistant-text').filter({ hasText: 'A real append while following' })).toHaveCount(1)
  await ui.tail()
  await page.reload()
  await ui.ready(alpha, 'A real append while following')
  await ui.tail()

  const withoutStorage = await browser.newContext({ baseURL, storageState: await page.context().storageState() })
  try {
    await withoutStorage.addInitScript(() => Object.defineProperty(window, 'localStorage', {
      get() {throw new DOMException('Storage denied by browser', 'SecurityError')},
    }))
    const denied = await withoutStorage.newPage()
    await denied.goto(`/s/${alpha}`)
    const chat = thread(denied)
    await chat.ready(alpha, 'A real append while following')
    await chat.tail()
    await denied.getByTestId('composer-input').fill('Draft with browser storage denied')
    await expect(denied.getByTestId('composer-input')).toHaveValue('Draft with browser storage denied')
  } finally {await withoutStorage.close()}
})

const entries = (page: Page) => page.evaluate(() => Object.entries<string>(localStorage).sort(([a], [b]) => a.localeCompare(b)))

async function savedReading(page: Page, origin: string, title: string) {
  const { api, create, turn } = await fixture(page, origin)
  const id = await create(title)
  for (let i = 0; i < 15; i++) {await turn(id, `QuietAlpha-${i} ${line.repeat(8)}`)}
  const ui = thread(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`/s/${id}`)
  await ui.ready(id, 'QuietAlpha-14')
  await ui.tail()
  const target = await ui.offTail()
  await page.reload()
  await ui.ready(id, 'QuietAlpha-14')
  await expect.poll(async () => {
    const found = await ui.read()
    return found.id === target.id && found.marker === target.marker && Math.abs(found.offset - target.offset) <= 2
  }).toBe(true)
  expect(ui.reads).toHaveLength(0)
  const saved = await entries(page)
  expect(saved.some(([key, value]) => key.startsWith('bangent:reading-position:v2:') && value.includes(`:${id}:`))).toBe(true)
  return { api, id, ui, saved }
}

test.describe('reading a shared session across the login boundary', () => {
  let probe: Awaited<ReturnType<typeof watchReadingEntry>> | undefined
  test.afterEach(async () => {
    const info = test.info()
    if (probe && info.status !== 'passed') {
      const body = JSON.stringify(await probe.report())
      process.stdout.write(`reading-entry-order ${body}\n`)
      const stages = probe.failureStages()
      if (stages) {process.stdout.write(`reading-entry-stages ${JSON.stringify(stages)}\n`)}
      await info.attach('reading-entry-order', { contentType: 'application/json', body })
    }
    probe = undefined
  })

  test('a fresh guest link reads the shared transcript without touching a valid owner position', async ({ page, browser, baseURL }) => {
    const title = 'Reading position alpha'
    const { api, id, saved } = await savedReading(page, baseURL!, title)
    await api.setShared(id, true)
    const localStorage = saved.map(([name, value]) => ({ name, value }))
    const guest = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [{ origin: baseURL!, localStorage }] } })
    try {
      const state = await guest.storageState()
      expect(state.cookies.length).toBe(0)
      const seeded = state.origins.find(item => item.origin === baseURL)?.localStorage.map(({ name, value }) => [name, value])
      expect(JSON.stringify(seeded?.sort(([a], [b]) => a.localeCompare(b))) === JSON.stringify(saved)).toBe(true)
      const tab = await guest.newPage()
      probe = await watchReadingEntry(tab)
      await tab.goto(`/s/${id}`)
      await expect(tab.getByRole('heading', { name: title })).toBeVisible()
      await expect(tab.getByText(/QuietAlpha-14/).first()).toBeVisible()
      expect(JSON.stringify(await entries(tab)) === JSON.stringify(saved)).toBe(true)
      const { events, dropped } = await probe.report()
      expect(dropped).toBe(0)
      const kinds = events.map(event => event.kind)
      expect(kinds).toContain('unmarked')
      expect(kinds).toContain('watching-storage')
      expect(kinds).toContain('guest-read')
      expect(kinds.filter(kind => ['getItem', 'setItem', 'removeItem', 'clear', 'api-write'].includes(kind))).toEqual([])
    } finally {await guest.close()}
  })

  const controlScope = 'f'.repeat(64)
  const control = [`bangent:reading-position:v2:${controlScope}`, JSON.stringify([[`${controlScope}:independent:revision`, { id: 'm1', offset: -20 }]])]
  async function markedEntry(page: Page, origin: string, title: string, loss?: Loss) {
    const { api, id, ui, saved } = await savedReading(page, origin, title)
    if (loss === 'revoke') {
      await ui.jump.click()
      await ui.tail()
      await page.reload()
      await ui.ready(id, 'QuietAlpha-14')
      await ui.tail()
    }
    expect((await api.setShared(id, true)).shared).toBe(true)
    if (loss === 'revoke') {
      await page.evaluate(entries => {for (const [key, value] of entries) {localStorage.setItem(key, value)}}, saved)
    }
    if (loss === 'clear') {
      await expect(page.getByTestId('composer-input')).toBeEditable()
      await expect(ui.jump).toBeVisible()
      expect((await ui.read()).gap).toBeGreaterThan(500)
      expect(JSON.stringify(await entries(page)) === JSON.stringify(saved)).toBe(true)
      await page.evaluate(([key, value]) => {
        if (localStorage.getItem(key) !== null) {throw new Error('reading entry: control already exists')}
        localStorage.setItem(key, value)
      }, control)
    }
    await expect(page).toHaveURL(`/s/${id}`)
    probe = await watchReadingEntry(page, title, loss !== 'revoke')
    expect(probe.marked).toBe(true)
    return { entry: probe, saved }
  }

  async function neutralLogin(page: Page, title: string, entry: NonNullable<typeof probe>, loss?: Loss) {
    await expect(page).toHaveURL('/login')
    await expect(page.getByTestId('login')).toBeVisible()
    await expect(page.getByTestId('chat-page')).toHaveCount(0)
    expect(await page.evaluate(old => !document.title.includes(old) && !document.body.innerText.includes(old)
      && !document.body.innerText.includes('QuietAlpha'), title)).toBe(true)
    await page.waitForLoadState('load')
    await expect(page.getByTestId('login-submit')).toBeEnabled()
    await checkLogin(page, title)
    const remaining = await entries(page)
    const log = await entry.report()
    expect(log.dropped).toBe(0)
    const kinds = log.events.map(event => event.kind)
    expect(kinds).toContain('marked')
    expect(kinds.filter(kind => ['guest-read', 'thread-read', 'api-write', 'setItem', 'clear', 'unavailable', 'detach', 'private-content', 'failed', 'exception'].includes(kind))).toEqual([])
    if (loss) {
      const proof = reloadEvidence(log, loss)
      expect(proof).toBeDefined()
      if (loss === 'clear') {expect(JSON.stringify(remaining) === JSON.stringify([control])).toBe(true)}
      return remaining
    } else {
      expect(log.events.filter(event => event.kind === 'commit').map(event => event.target)).toEqual(['login'])
      expect(kinds).toContain('locked')
      expect(kinds).toContain('removeItem')
    }
    expect(remaining.some(([key]) => key.startsWith('bangent:reading-position:'))).toBe(false)
    return remaining
  }

  async function signInAtHome(page: Page, title: string, entry: NonNullable<typeof probe>) {
    await page.getByTestId('login-email').fill(e2eOwner.email)
    await page.getByTestId('login-password').fill(e2eOwner.password)
    await page.getByTestId('login-submit').click()
    await expect(page).toHaveURL('/')
    await page.waitForLoadState('load')
    await expect(page.getByTestId('empty-state')).toBeVisible()
    await expect(page.locator('aside [aria-current="page"]')).toHaveCount(0)
    await expect(page.locator('aside').getByTestId('session-row').filter({ hasText: title })).toBeVisible()
    const input = page.getByTestId('composer-input')
    await expect(input).toBeEditable()
    await expect(input).toHaveValue('')
    await input.fill('New conversation')
    await expect(input).toHaveValue('New conversation')
    await input.clear()
    await expect(input).toHaveValue('')
    await checkHome(page)
    expect(JSON.stringify(await entries(page)) === JSON.stringify([control])).toBe(true)
    const log = await entry.report()
    expect(reloadEvidence(log, 'clear', 'home')).toBeDefined()
    const body = JSON.stringify({ ...log, stages: entry.failureStages() })
    process.stdout.write(`reading-entry-order ${body}\n`)
    await test.info().attach('reading-entry-order', { contentType: 'application/json', body })
  }

  for (const reload of [false, true]) {
    test(reload ? 'immediate reload races cookie loss on the marked entry' : 'losing login locks the marked entry before leaving for neutral sign-in', async ({ page, baseURL }) => {
      const title = reload ? 'Reading during reload' : 'Reading during login loss'
      const { entry } = await markedEntry(page, baseURL!, title, reload ? 'clear' : undefined)
      const release = Promise.withResolvers<void>()
      if (!reload) {
        await page.route('/login', async route => {
          const request = route.request()
          if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
            entry.record('gate-enter')
            await release.promise
          }
          await route.continue()
        })
      }
      try {
        entry.record('clear-start')
        await page.context().clearCookies()
        entry.record('clear-done')
        if (reload) {
          await entry.reload('clear')
        } else {
          // A real input also exercises the guard on browsers that don't signal CookieStore changes.
          await page.keyboard.press('Tab')
          entry.record('sample-check')
          await expect.poll(entry.retired).toBe(true)
          expect(entry.retired()).toBe(true)
        }
      } finally {
        if (!reload) {entry.record('gate-release')}
        release.resolve()
      }
      await neutralLogin(page, title, entry, reload ? 'clear' : undefined)
      if (reload) {await signInAtHome(page, title, entry)}
    })
  }

  test.describe('server-side loss without a cookie-change race', () => {
    test.use({ storageState: { cookies: [], origins: [] } })

    test('the marked session reloads completely after revocation and never becomes a guest view', async ({ page, context, baseURL }) => {
      await loginOwner(context, baseURL!)
      const headers = await ownerHeaders(context, baseURL!)
      const title = 'Reading after revocation'
      const { entry, saved } = await markedEntry(page, baseURL!, title, 'revoke')
      // Keep the real first identity answer behind the marked document's load, not a timer or a mock.
      const release = Promise.withResolvers<void>()
      await page.route('/api/auth/me', async route => {await release.promise; await route.continue()}, { times: 1 })
      try {
        entry.record('revoke-start')
        const revoked = await context.request.post('/api/auth/logout/revoke', { headers })
        expect(revoked.status()).toBe(200)
        expect(await revoked.json()).toEqual({ revoked: true })
        entry.record('revoke-done')
        await entry.reload('revoke')
      } finally {release.resolve()}
      const remaining = await neutralLogin(page, title, entry, 'revoke')
      expect(JSON.stringify(remaining) === JSON.stringify(saved)).toBe(true)
    })
  })
})

test('keeps the saved row when a taller viewport needs an append missing from the preview', async ({ page, baseURL }) => {
  const { create, turn } = await fixture(page, baseURL!)
  const id = await create('Taller viewport')
  const other = await create('Other viewport')
  for (let i = 0; i < 6; i++) {await turn(id, `Reading ${i} ${line.repeat(8)}`)}
  await turn(other, 'Another conversation')
  const ui = thread(page)
  await page.setViewportSize({ width: 1366, height: 665 })
  await page.goto(`/s/${id}`)
  await ui.ready(id, 'Reading 5')
  await ui.port.hover()
  await page.mouse.wheel(0, -145)
  await expect(ui.jump).toBeVisible()
  const saved = await ui.read()
  expect(saved.id).toBeTruthy()
  expect(saved.gap).toBeLessThan(290)

  await ui.select('Other viewport')
  await ui.ready(other, 'Another conversation')
  await page.setViewportSize({ width: 1366, height: 955 })
  await turn(id, `Appended while away ${line.repeat(20)}`)
  await ui.cachedReturn(id, 'Taller viewport', saved)
  await ui.ready(id, 'Appended while away')
  await ui.same(saved, 'the actual append fills the new space')
  await page.reload()
  await ui.ready(id, 'Appended while away')
  await ui.same(saved, 'the preview did not forget the position')
})

test('seeks a far compact page with bounded versioned history; newer navigation wins and a replaced transcript follows the tail', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const { api, create, turn } = await fixture(page, baseURL!)
  const alpha = await create('Paged reading alpha')
  const beta = await create('Paged reading beta')
  await turn(alpha, `Early page prologue ${line.repeat(20)}`)
  const marker = 'Early page reading marker'
  await turn(alpha, `${marker} ${line.repeat(34)}`)
  for (const n of [1, 2, 3, 4, 5]) {await turn(alpha, `Bulk page ${n}\n\n${'synthetic filler '.repeat(8500)}`)}
  await turn(alpha, `Latest page end ${line.repeat(8)}`)
  await turn(beta, 'Different page in beta')
  const snapshot = await api.get(alpha, { compact: true })
  expect(snapshot.history.before).not.toBeNull()
  const ui = thread(page)
  await page.goto(`/s/${alpha}`)
  await ui.ready(alpha, 'Latest page end')
  await expect(ui.users.filter({ hasText: marker })).toHaveCount(0)
  const readEarly = async () => {
    for (let i = 0; i < 5 && await ui.users.filter({ hasText: marker }).count() === 0; i++) {
      const shown = await ui.users.count()
      await ui.top()
      await expect.poll(() => ui.users.count()).toBeGreaterThan(shown)
    }
    expect(ui.reads.length).toBeGreaterThan(1)
    await ui.users.filter({ hasText: marker }).evaluate((row) => {
      const port = row.closest<HTMLElement>('[data-testid="transcript-scroll"]')!
      port.scrollTop += row.getBoundingClientRect().top - port.getBoundingClientRect().top + 37
    })
    await expect.poll(async () => (await ui.read()).marker).toContain(marker)
  }
  await readEarly()
  const saved = await ui.read()
  expect(saved.offset).toBeCloseTo(-37, 0)
  expect(Number(saved.id?.slice(1))).toBeLessThan(parseCursor(snapshot.history.before!)!.seq)
  await shot(page, 'old-page-before-reload')
  ui.reads.length = 0
  await ui.select('Paged reading beta')
  await ui.ready(beta, 'Different page in beta')
  await ui.cachedReturn(alpha, 'Paged reading alpha', saved)
  await ui.ready(alpha, marker)
  await ui.same(saved, 'same-version page already in browser memory')
  expect(ui.reads).toHaveLength(0)
  await page.reload()
  await ui.ready(alpha, marker)
  await ui.same(saved, 'position on a page outside the newest compact snapshot')
  expect(requestAfter(ui.reads[0])).toBe(Number(saved.id?.slice(1)) - 1)
  expect(await ui.settled()).toBeLessThanOrEqual(2)
  expect(ui.reads.every((url) => url.searchParams.get('traceEpoch') === snapshot.traceEpoch && url.searchParams.get('compact') === '1' && url.searchParams.get('openui') === '2' && url.searchParams.get('collections') === '1')).toBe(true)
  await shot(page, 'old-page-after-reload')

  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  await page.route(`**/api/sessions/${alpha}/history?*`, async (route) => {
    const response = await route.fetch()
    started.resolve()
    try {await release.promise; await route.fulfill({ response })} catch { /* Already aborted when the visit changed. */ }
    finally {finished.resolve()}
  }, { times: 1 })
  await page.reload()
  try {
    await started.promise
    await expect(ui.port).toHaveAttribute('aria-busy', 'true')
    await expect(ui.port.getByRole('status')).toHaveText('Loading messages')
    await expect(ui.users).toHaveCount(0)
    await expect(ui.jump).toBeVisible()
    await page.getByTestId('composer-input').fill('Draft stays editable while history is pending')
    await expect(page.getByTestId('composer-input')).toHaveValue('Draft stays editable while history is pending')
    await ui.select('Paged reading beta')
    await ui.ready(beta, 'Different page in beta')
    await ui.tail()
  } finally {release.resolve()}
  await finished.promise
  await ui.tail()
  await ui.select('Paged reading alpha')
  await ui.ready(alpha, marker)
  await ui.same(saved, 'late response did not overwrite the saved position')

  await page.route(`**/api/sessions/${alpha}/history?*`, (route) => route.fulfill({ status: 503 }), { times: 1 })
  await page.reload()
  await ui.ready(alpha, 'Latest page end')
  await ui.tail()
  await expect(ui.port).toHaveAttribute('aria-busy', 'false')

  const hold = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  await page.route(`**/api/sessions/${alpha}/history?*`, async (route) => {
    const response = await route.fetch()
    held.resolve()
    try {await hold.promise; await route.fulfill({ response })} catch { /* Cancelled by the jump. */ }
    finally {done.resolve()}
  }, { times: 1 })
  await page.reload()
  try {
    await held.promise
    await expect(ui.port.getByRole('status')).toHaveText('Loading messages')
    await ui.jump.click()
    await ui.ready(alpha, 'Latest page end')
    await ui.tail()
  } finally {hold.resolve()}
  await done.promise
  await ui.tail()
  await expect(ui.users.filter({ hasText: marker })).toHaveCount(0)

  await readEarly()
  await ui.same(saved, 'manual return after cancelling a seek')
  ui.reads.length = 0
  await api.bash(alpha, 'printf round9-real-replacement')
  await expect.poll(async () => (await api.get(alpha, { compact: true })).traceEpoch).not.toBe(snapshot.traceEpoch)
  await expect(ui.port.getByTestId('bash-run').filter({ hasText: 'round9-real-replacement' })).toBeVisible()
  await ui.tail()
  await page.reload()
  await ui.ready(alpha, 'Latest page end')
  await ui.tail()
  // The position saved for the old transcript is not sought: the page may read ahead above the tail, never forward to it.
  expect(ui.reads.filter((url) => url.searchParams.has('after'))).toHaveLength(0)
})

test('keeps locked reading through an idless SSE reset, but tails a replaced transcript', async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  const { api, create, turn } = await fixture(page, baseURL!)
  const id = await create('Reset while reading')
  const first = 'Already loaded prefix'
  // The whole transcript fits the snapshot's first page; the turn that arrives during recovery moves its start forward.
  await turn(id, `${first}\n\n${line.repeat(150)}`)
  for (let i = 0; i < 6; i++) {await turn(id, `Reset fixture ${i}\n\n${line.repeat(20)}`)}
  const before = await api.get(id, { compact: true })
  expect(before.history.before).toBeNull()
  expect(before.traceEpoch).toBeTruthy()
  const host = parseCursor(before.cursor!)!.epoch
  const sendReset = Promise.withResolvers<void>()
  const snapshotHeld = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const events = `**/api/sessions/${id}/events?compact=1&openui=2&collections=1`
  await page.route(events, async (route) => {
    await sendReset.promise
    const response = await route.fetch({ headers: { ...route.request().headers(), 'last-event-id': `${host}:2147483647` } })
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toContain('text/event-stream')
    expect(await response.text()).toMatch(/^data:\s*\{"type":"bangent_reset"\}\r?\n\r?\n$/)
    await route.fulfill({ response })
  }, { times: 1 })

  const ui = thread(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`/s/${id}`)
  await ui.ready(id, 'Reset fixture 5')
  const saved = await ui.offTail()
  await page.route(`**/api/sessions/${id}?compact=1&openui=2&collections=1`, async (route) => {
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    const snapshot = await createClient({ fetch: async () => new Response(await response.text()) }).sessions.get(id)
    expect(snapshot.traceEpoch).toBe(before.traceEpoch)
    expect(parseCursor(snapshot.cursor!)?.seq).toBeGreaterThan(parseCursor(before.cursor!)!.seq)
    const newBase = parseCursor(snapshot.history.before ?? '')?.seq
    expect(newBase).toBeGreaterThan(0)
    expect(newBase).toBeLessThan(before.view.messages.length)
    snapshotHeld.resolve()
    await release.promise
    await route.fulfill({ response })
  }, { times: 1 })

  try {
    await turn(id, `Arrived before the replacement snapshot\n\n${line.repeat(400)}`)
    sendReset.resolve()
    await snapshotHeld.promise
    await page.evaluate(() => new Promise<void>((resolve) => {requestAnimationFrame(() => requestAnimationFrame(() => resolve()))}))
    await ui.same(saved, 'while recovery snapshot is held', true)
    release.resolve()
    await expect(ui.users.filter({ hasText: 'Arrived before the replacement snapshot' })).toHaveCount(1)
    await expect(ui.users.filter({ hasText: first })).toHaveCount(1)
    await ui.same(saved, 'after same-version snapshot', true)
    await turn(id, 'Arrived on the recovered SSE stream')
    await expect(ui.users.filter({ hasText: 'Arrived on the recovered SSE stream' })).toHaveCount(1)
    await ui.same(saved, 'after recovered SSE append', true)
    const anchors = await ui.port.locator('[data-reading-anchor]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-reading-anchor')))
    expect(new Set(anchors).size).toBe(anchors.length)
    expect(ui.reads).toHaveLength(0)

    await api.bash(id, 'printf reset-with-new-version')
    await expect.poll(async () => (await api.get(id, { compact: true })).traceEpoch).not.toBe(before.traceEpoch)
    await expect(ui.port.getByTestId('bash-run').filter({ hasText: 'reset-with-new-version' })).toBeVisible()
    await expect(ui.users.filter({ hasText: first })).toHaveCount(0)
    await ui.tail()
    expect(ui.reads).toHaveLength(0)
  } finally {
    sendReset.resolve()
    release.resolve()
  }
})

test('a newest page shorter than the screen fills itself upward and stays at the tail', async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  const { api, create, turn } = await fixture(page, baseURL!)
  const id = await create('Short newest page')
  // Quotes escape to two characters each: one message larger than a page, within the prompt's length limit.
  await api.prompt(id, { text: `Long opening\n\n${'"'.repeat(190_000)}` })
  await expect.poll(async () => {
    const { view } = await api.get(id, { compact: true })
    return !view.running && JSON.stringify(view.messages.at(-1)).includes('ack: Long opening')
  }, { timeout: 30_000 }).toBe(true)
  for (const n of [1, 2]) {await turn(id, `Short turn ${n}`)}
  const snapshot = await api.get(id, { compact: true })
  expect(snapshot.history.before).not.toBeNull()
  expect(snapshot.view.messages.some((entry) => entry.role === 'user' && JSON.stringify(entry.content).includes('Long opening'))).toBe(false)
  const ui = thread(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`/s/${id}`)
  await ui.ready(id, 'Short turn 2')
  await expect(ui.users.filter({ hasText: 'Long opening' })).toHaveCount(1)
  expect(await ui.settled()).toBe(1)
  expect(requestBefore(ui.reads[0])).toBe(parseCursor(snapshot.history.before!)!.seq)
  await ui.tail()
  await expect(ui.jump).toBeHidden()
  await expect(ui.port.getByTestId('history-start')).toHaveAttribute('data-status', 'idle')
  expect(await ui.settled()).toBe(1)
  await shot(page, 'short-tail-filled')
})

test.describe('scrolling pages a restored compact history window both ways', () => {
  for (const scenario of ['separated', 'adjacent'] as const) {
    test(`reads ahead of the reader in both directions when the window is ${scenario}`, async ({ page, baseURL }) => {
      test.setTimeout(150_000)
      const { api, create, turn } = await fixture(page, baseURL!)
      const id = await create(`Restored history ${scenario}`)
      const firstMarker = 'History begins here'
      const upperMarker = 'Older reading window'
      const nearMarker = 'Reading before the latest page'
      const lastMarker = 'Newest saved message'
      const large = 'synthetic filler '.repeat(11_000)
      for (const prompt of [
        `${firstMarker}\n\n${large}`, `Divider A\n\n${large}`, `${upperMarker} ${line.repeat(20)}`,
        `Divider B\n\n${large}`, `Divider C\n\n${large}`, `${nearMarker} ${line.repeat(20)}`,
        `Divider D\n\n${large}`, `Divider E\n\n${large}`, lastMarker,
      ]) {await turn(id, prompt)}
      const snapshot = await api.get(id, { compact: true })
      const snapshotBase = parseCursor(snapshot.history.before!)!.seq
      // Separated: pages away from the snapshot. Adjacent: the message just before it, so the restored page reaches the tail.
      const marker = scenario === 'separated' ? upperMarker : 'Divider E'
      const ui = thread(page)
      const target = ui.users.filter({ hasText: marker })
      const start = ui.port.getByTestId('history-start')
      const end = ui.port.getByTestId('history-end')
      const indexes = () => ui.port.locator('[data-reading-anchor]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-reading-anchor')))
      const firstIndex = async () => Number((await indexes())[0]?.match(/^m(\d+)/)?.[1])
      const assertUnique = async () => {
        const ids = await indexes()
        expect(new Set(ids).size).toBe(ids.length)
      }
      const assertAnchor = async (anchor: Awaited<ReturnType<typeof ui.read>>, label: string) => {
        expect(anchor.id).toBeTruthy()
        const row = ui.port.locator(`[data-turn="${anchor.id}"]`)
        const offset = () => row.evaluate((element) => {
          const port = element.closest<HTMLElement>('[data-testid="transcript-scroll"]')!
          return Math.round(element.getBoundingClientRect().top - port.getBoundingClientRect().top)
        })
        await expect.poll(async () => Math.abs((await offset()) - anchor.offset), { message: label }).toBeLessThanOrEqual(2)
        await test.info().attach(label, { contentType: 'application/json', body: JSON.stringify({ id: anchor.id, before: anchor.offset, after: await offset() }) })
      }
      const readFrom = async (row: typeof target) => {
        await row.evaluate((element) => {
          const port = element.closest<HTMLElement>('[data-testid="transcript-scroll"]')!
          port.scrollTop += element.getBoundingClientRect().top - port.getBoundingClientRect().top + 37
        })
        await expect.poll(async () => (await ui.read()).marker).toContain(marker)
        const saved = await ui.read()
        expect(saved.offset).toBe(-37)
        await expect.poll(() => page.evaluate(() => {
          const key = Object.keys(localStorage).find(name => name.startsWith('bangent:reading-position:v2:'))
          return key ? localStorage.getItem(key) : ''
        })).toContain(`"${saved.id}"`)
        return saved
      }
      const checkReads = (reads: ReadonlyArray<URL>) => {
        for (const url of reads) {
          expect(url.searchParams.get('compact')).toBe('1')
          expect(url.searchParams.get('openui')).toBe('2')
          expect(url.searchParams.get('collections')).toBe('1')
          expect(url.searchParams.get('traceEpoch')).toBe(snapshot.traceEpoch)
        }
      }

      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto(`/s/${id}`)
      await ui.ready(id, lastMarker)
      expect(snapshot.view.messages.some((entry) => entry.role === 'user' && JSON.stringify(entry.content).includes(marker))).toBe(false)
      await expect(start.getByRole('button')).toHaveCount(0)
      for (let i = 0; i < 6 && await target.count() === 0; i++) {
        const first = await firstIndex()
        await ui.top()
        await expect.poll(firstIndex).toBeLessThan(first)
      }
      expect(ui.reads.length).toBeGreaterThanOrEqual(scenario === 'separated' ? 2 : 1)
      const saved = await readFrom(target)
      const seen = Promise.withResolvers<URL>()
      const held = Promise.withResolvers<void>()
      await page.route((url) => url.pathname === `/api/sessions/${id}/history` && url.searchParams.has('before'), async (route) => {
        seen.resolve(new URL(route.request().url()))
        await held.promise
        if (scenario === 'adjacent') {await route.fulfill({ status: 503, contentType: 'text/plain', body: 'unavailable' })}
        else {await route.continue()}
      }, { times: 1 })
      ui.reads.length = 0
      await page.reload()
      await ui.ready(id, marker)
      await ui.same(saved, `${scenario} reading window restored`)
      expect(requestAfter(ui.reads[0])).toBe(Number(saved.id?.slice(1)) - 1)
      expect(await ui.settled()).toBeLessThanOrEqual(2)
      checkReads(ui.reads)
      const restoredFirst = await firstIndex()
      expect(restoredFirst).toBeGreaterThan(0)
      if (scenario === 'separated') {
        expect(restoredFirst).toBeLessThan(snapshotBase)
        await expect(end).toHaveCount(1)
        await expect(ui.users.filter({ hasText: lastMarker })).toHaveCount(0)
        await expect(ui.jump).toBeVisible()
      } else {
        await expect(end).toHaveCount(0)
      }
      await expect(start).toHaveCount(1)
      await assertUnique()
      await shot(page, `restored-${scenario}`)

      await ui.top()
      expect(requestBefore(await seen.promise)).toBe(restoredFirst)
      await expect(start).toHaveAttribute('data-status', 'loading')
      const anchor = await ui.read()
      const atRequest = ui.reads.length
      held.resolve()
      if (scenario === 'adjacent') {
        await expect(start).toHaveAttribute('data-status', 'failed')
        await shot(page, 'history-failed')
        expect(await firstIndex()).toBe(restoredFirst)
        await start.getByTestId('history-start-retry').click()
      }
      await expect.poll(firstIndex).toBeLessThan(restoredFirst)
      await assertAnchor(anchor, `${scenario} a page read above keeps the viewport still`)
      expect(await ui.settled()).toBe(atRequest + (scenario === 'adjacent' ? 1 : 0))
      await assertUnique()

      if (scenario === 'separated') {
        const requested = ui.reads.length
        for (let i = 0; i < 8 && await end.count() > 0; i++) {
          const first = await firstIndex()
          const shown = (await indexes()).length
          const shownReads = ui.reads.length
          await end.scrollIntoViewIfNeeded()
          const below = await ui.read()
          await expect.poll(async () => (await end.count()) === 0 || (await indexes()).length > shown).toBe(true)
          expect(await firstIndex()).toBe(first)
          await assertAnchor(below, `page ${i} read below keeps the viewport still`)
          expect(await ui.settled() - shownReads).toBeLessThanOrEqual(2)
          await assertUnique()
        }
        await expect(end).toHaveCount(0)
        const forward = ui.reads.slice(requested).filter((url) => url.searchParams.has('after'))
        expect(forward.length).toBeGreaterThanOrEqual(1)
        checkReads(forward)
        const seqs = forward.map(requestAfter)
        expect(seqs).toEqual([...seqs].sort((a, b) => a! - b!))
        expect(seqs[0]).toBeGreaterThan(restoredFirst)
        await expect(ui.users.filter({ hasText: nearMarker })).toHaveCount(1)
        await expect(ui.users.filter({ hasText: lastMarker })).toHaveCount(1)
        await shot(page, 'joined-tail')
      }

      for (let i = 0; i < 8 && await start.count() > 0; i++) {
        const first = await firstIndex()
        const before = ui.reads.length
        await ui.top()
        await expect.poll(async () => (await start.count()) === 0 || (await firstIndex()) < first).toBe(true)
        expect(await ui.settled() - before).toBeLessThanOrEqual(2)
      }
      await expect(ui.users.first()).toContainText(firstMarker)
      await expect(start).toHaveCount(0)
      await assertUnique()
      checkReads(ui.reads)

      if (scenario === 'separated') {
        await readFrom(target)
        await page.reload()
        await ui.ready(id, marker)
        await expect(end).toHaveCount(1)
        await ui.jump.click()
        await expect(ui.users.filter({ hasText: lastMarker })).toHaveCount(1)
        await expect(end).toHaveCount(0)
        await ui.tail()
        await expect(ui.jump).toBeHidden()
        await page.reload()
        await ui.ready(id, lastMarker)
        await ui.tail()
      }
    })
  }
})

const deliveryDiff = (site: string, rows: number) => [
  '```diff', `--- a/${site}`, `+++ b/${site}`, `@@ -0,0 +1,${rows} @@`,
  ...Array.from({ length: rows }, (_, i) => `+${site} stop ${i + 1}`), '```',
].join('\n')

test('compact diffs keep the last sentence in view until the reader scrolls up, then restore the same line', async ({ page, baseURL }) => {
  const { create, turn } = await fixture(page, baseURL!)
  const id = await create('Delivery notes')
  const end = 'Both sites are ready for delivery.'
  await turn(id, `[[echo]] ${[deliveryDiff('routes', 27), deliveryDiff('north', 9), deliveryDiff('central', 9), end].join('\n\n')}`)
  const ui = thread(page)
  const answer = ui.port.getByTestId('assistant-message')
  const folded = () => expect(answer.locator('[data-folded="true"]')).toHaveCount(3)
  await page.setViewportSize({ width: 480, height: 720 })
  await page.goto(`/s/${id}`)
  await folded()
  await expect(answer.getByText(end)).toBeInViewport({ ratio: 1 })
  await ui.tail()

  await ui.port.hover()
  await page.mouse.wheel(0, -100)
  await expect.poll(async () => (await ui.read()).gap).toBeGreaterThan(95)
  const marker = answer.getByText('+north stop 8', { exact: true })
  const y = () => marker.evaluate((line) => line.getBoundingClientRect().top)
  await expect(marker).toBeInViewport({ ratio: 1 })
  const before = await y()
  await page.reload()
  await folded()
  await expect(ui.jump).toBeVisible()
  await expect.poll(async () => Math.abs(await y() - before)).toBeLessThanOrEqual(2)
})

const northStop = (tab: Page) => tab.getByTestId('assistant-message').getByText('+north stop 1', { exact: true })
const northOffset = (tab: Page) => northStop(tab).evaluate(el => el.getBoundingClientRect().top - el.closest('[data-testid="transcript-scroll"]')!.getBoundingClientRect().top)

test('closing as a diff above the reader folds preserves the first line, but not after jumping to latest', async ({ page, context, baseURL }) => {
  const { create, turn } = await fixture(page, baseURL!)
  const id = await create('Reading during resize')
  await turn(id, `[[echo]] ${[deliveryDiff('routes', 27), deliveryDiff('north', 9), deliveryDiff('central', 9), 'Delivery confirmed.'].join('\n\n')}`)
  const ui = thread(page)
  await page.setViewportSize({ width: 780, height: 720 })
  await page.goto(`/s/${id}`)
  await expect(northStop(page)).toBeVisible()
  await ui.tail()
  await ui.port.hover()
  await page.mouse.wheel(0, Math.round(await northOffset(page)) - 4)
  await expect(ui.jump).toBeVisible()
  await expect(northStop(page)).toBeInViewport({ ratio: 1 })
  const before = await northOffset(page)

  // Close on the fold itself: waiting for a scroll event would let the ordinary scroll handler catch up.
  const compact = { width: 480, height: 720 }
  const first = ui.port.getByTestId('diff-block').first()
  const height = await first.evaluate(el => el.clientHeight)
  await Promise.all([
    page.waitForFunction(h => document.querySelector('[data-testid="diff-block"]')!.clientHeight < h, height),
    page.setViewportSize(compact),
  ])
  const closed = page.waitForEvent('close')
  await page.close({ runBeforeUnload: true })
  await closed
  const next = await context.newPage()
  await next.setViewportSize(compact)
  await next.goto(`/s/${id}`)
  await expect(northStop(next)).toBeInViewport({ ratio: 1 })
  await expect.poll(async () => Math.abs(await northOffset(next) - before)).toBeLessThanOrEqual(2)
  await thread(next).jump.click()
  await next.reload()
  await expect(northStop(next)).toBeVisible()
  await thread(next).tail()
})

test('a line in a long reply stays put across the compact breakpoint and on reopen', async ({ page, baseURL }) => {
  const { create, turn } = await fixture(page, baseURL!)
  const id = await create('Route changes')
  const marker = 'Warehouse gate'
  await turn(id, `[[echo]] ${[...Array<string>(16).fill(line.repeat(4)), `## ${marker}`, ...Array<string>(30).fill('Confirm delivery.')].join('\n\n')}`)
  const ui = thread(page)
  const heading = ui.port.getByRole('heading', { name: marker })
  const y = () => heading.evaluate(el => el.getBoundingClientRect().top - el.closest('[data-testid="transcript-scroll"]')!.getBoundingClientRect().top)
  const sameLine = async (before: number) => {
    await expect(heading).toBeInViewport({ ratio: 1 })
    await expect.poll(async () => Math.abs(await y() - before)).toBeLessThanOrEqual(2)
  }
  await page.setViewportSize({ width: 860, height: 720 })
  await page.goto(`/s/${id}`)
  await expect(heading).toBeVisible()
  await ui.tail()
  await ui.port.hover()
  await page.mouse.wheel(0, Math.round(await y()) - 12)
  await expect(ui.jump).toBeVisible()
  await expect(heading).toBeInViewport({ ratio: 1 })
  const before = await y()
  await page.setViewportSize({ width: 480, height: 720 })
  await sameLine(before)
  await page.reload()
  await sameLine(before)
})

test('a short user message stays at the reading edge when earlier turns reflow across the compact breakpoint', async ({ page, baseURL }) => {
  const { create, turn } = await fixture(page, baseURL!)
  const id = await create('Delivery schedule')
  await turn(id, `[[echo]] ${line.repeat(50)}`)
  const marker = 'Confirm the delivery time.'
  await turn(id, marker)
  await turn(id, line.repeat(50))
  const ui = thread(page)
  await page.setViewportSize({ width: 480, height: 720 })
  await page.goto(`/s/${id}`)
  await ui.ready(id, marker)
  await ui.tail()
  const prompt = ui.users.filter({ hasText: marker })
  const offset = await prompt.evaluate(el => el.getBoundingClientRect().top - el.closest('[data-testid="transcript-scroll"]')!.getBoundingClientRect().top)
  await ui.port.hover()
  await page.mouse.wheel(0, Math.round(offset) + 6)
  await expect(ui.jump).toBeVisible()
  const saved = await ui.read()
  expect(saved.marker).toBe(marker)
  expect(saved.offset).toBeLessThanOrEqual(0)
  await page.setViewportSize({ width: 860, height: 720 })
  await ui.same(saved, 'user message after reflow')
})

test('one wheel back to the tail after a resize resumes following and clears the reading position', async ({ page, baseURL }) => {
  const { create, turn } = await fixture(page, baseURL!)
  const id = await create('Resized notes')
  await turn(id, `[[echo]] ${line.repeat(80)}`)
  const ui = thread(page)
  await page.setViewportSize({ width: 480, height: 720 })
  await page.goto(`/s/${id}`)
  await expect(ui.port.getByTestId('assistant-message')).toBeVisible()
  await ui.tail()
  await ui.port.hover()
  await page.mouse.wheel(0, -96)
  await expect.poll(async () => (await ui.read()).gap).toBe(96)
  await page.setViewportSize({ width: 480, height: 760 })
  await expect.poll(async () => (await ui.read()).gap).toBe(56)
  await page.mouse.wheel(0, 500)
  await ui.tail()
  await turn(id, `[[echo]] Updated notes. ${line.repeat(10)}`)
  const latest = ui.port.getByTestId('assistant-message').last()
  await expect(latest).toContainText('Updated notes.')
  await ui.tail()
  await page.reload()
  await expect(latest).toContainText('Updated notes.')
  await ui.tail()
})

for (const touch of [false, true]) {
  test.describe(`interrupting the scroll on send by ${touch ? 'touch' : 'wheel'}`, () => {
    test.use({ viewport: { width: touch ? 390 : 1366, height: 844 }, hasTouch: touch, isMobile: touch })

    test('one reverse gesture moves back into history and keeps the same line while the answer grows', async ({ page, baseURL }) => {
      const { create, turn } = await fixture(page, baseURL!)
      const id = await create('Reading the inventory')
      await turn(id, Array.from({ length: 300 }, (_, i) => `Box ${i}: check the label`).join('\n'))
      const ui = thread(page)
      await page.goto(`/s/${id}`)
      await ui.ready(id, 'Box 299')
      await ui.tail()
      await ui.port.hover()
      await page.mouse.wheel(0, -4000)
      await expect.poll(async () => (await ui.read()).gap).toBeGreaterThan(3500)
      await page.getByTestId('composer-input').fill('Continue [[slow]]')
      const port = await ui.port.elementHandle()
      const start = await port.evaluate(node => node.scrollTop)
      const { x, width } = (await ui.users.first().boundingBox())!
      const { y, height } = (await ui.port.boundingBox())!
      const point = (fraction: number) => ({ x: x + width / 2, y: y + height * fraction })
      const finger = touch ? await page.context().newCDPSession(page) : null
      await page.getByTestId('send-button').click()
      if (!finger) {await page.mouse.move(x + width / 2, y + height / 3)}
      await page.waitForFunction(({ node, start }) => node.scrollTop > start + 150, { node: port, start })

      // A passive wheel listener can already see the wheel delta. Compare with the frame before the input.
      const hit = await port.evaluateHandle((node, touch) => {
        let before: { top: number; remaining: number } | undefined
        let moveMs: number | undefined
        let top = node.scrollTop
        const frame = () => { top = node.scrollTop; raf = requestAnimationFrame(frame) }
        let raf = requestAnimationFrame(frame)
        node.addEventListener(touch ? 'touchmove' : 'wheel', event => {
          cancelAnimationFrame(raf)
          const message = node.querySelector('[data-testid="user-message"]')
          if (event.isTrusted && message && event.composedPath().includes(message)) {
            before = { top, remaining: node.scrollHeight - node.clientHeight - top }
            moveMs = event.timeStamp
          }
        }, { once: true, passive: true })
        const read = () => before
        if (!touch) {return { read }}

        // Find the first fully visible Box label by its rendered glyph, not the message prefix or a guessed line height.
        const visibleBox = (message: Element | null | undefined, edge: number, box?: number) => {
          const text = message?.querySelector('p')?.firstChild
          if (text?.nodeType !== Node.TEXT_NODE) {return null}
          const labels = Array.from((text.textContent ?? '').matchAll(/^Box (\d{1,3}):/gm))
          const range = document.createRange()
          // Once stopped, remeasure that label even if it just crosses the top edge.
          let low = box ?? 0, high = box === undefined ? labels.length : low + 1
          let visible = null
          while (low < high) {
            const mid = (low + high) >>> 1
            const label = labels[mid]
            range.setStart(text, label.index)
            range.setEnd(text, label.index + label[0].length)
            const rect = range.getBoundingClientRect()
            if (box === undefined && rect.top < edge) {low = mid + 1; continue}
            high = mid
            if (rect.height && rect.bottom <= edge + node.clientHeight) {
              visible = { box: Number(label[1]), lineOffset: rect.top - edge }
            }
          }
          return visible
        }
        let line: ReturnType<typeof visibleBox> = null
        const sample = (event?: Event, user?: Element, measuredOffset?: number) => {
          const ms = performance.now()
          try {
            const edge = node.getBoundingClientRect().top
            const message = event ? node.querySelector('[data-testid="user-message"]') : user
            const offset = measuredOffset ?? (message ? Math.round(message.getBoundingClientRect().top - edge) : null)
            return { ms, eventMs: event?.timeStamp, scrollTop: node.scrollTop, offset, line: visibleBox(message, edge, line?.box),
              height: node.scrollHeight, viewport: node.clientHeight, sampleMs: performance.now() - ms }
          } catch {return null}
        }
        type Moment = Exclude<TouchStage, 'done'> | 'firstPoll' | 'release' | 'preMoveEnd' | 'preReleaseEnd'
          | 'otherEnd' | 'staleEnd' | 'firstReversedEnd' | 'laterReversedEnd' | 'firstMismatch'
        const points: Partial<Record<Moment, ReturnType<typeof sample>>> = { release: null, firstReversedEnd: null }
        const events = new AbortController()
        const options = { passive: true, signal: events.signal }
        let touchStartMs: number | undefined
        let finger: Touch | undefined
        let interruption: Record<string, number> | undefined
        const interrupt = (event: Event) => {
          interruption ??= { [event.type]: event.timeStamp, top: node.scrollTop }
        }
        let reverse: { eventMs: number; top: number } | undefined
        let drag: typeof reverse
        const isTouch = (event: Event): event is TouchEvent =>
          event.isTrusted && 'touches' in event && 'changedTouches' in event && event.composedPath().includes(node)
        node.addEventListener('touchstart', event => {
          if (!isTouch(event)) {return}
          if (finger || event.touches.length !== 1) {interrupt(event)}
          finger = event.touches[0]
          touchStartMs = event.timeStamp
        }, options)
        node.addEventListener('touchmove', event => {
          if (!isTouch(event)) {return}
          const current = event.touches[0]
          if (!finger || current?.identifier !== finger.identifier || current.target !== finger.target
            || current.clientY <= finger.clientY || moveMs === undefined || moveMs < touchStartMs!) {interrupt(event)}
        }, options)
        node.addEventListener('touchcancel', interrupt, options)
        node.addEventListener('scroll', event => {
          if (!event.isTrusted || event.target !== node || !before || moveMs === undefined || event.timeStamp < moveMs || points.firstReversedEnd) {return}
          const top = node.scrollTop
          if (reverse && (event.timeStamp < reverse.eventMs || top > reverse.top)) {interrupt(event); return}
          // Further scroll events must continue the reversal. Text can grow without scrolling.
          if (points.release && (top === reverse?.top || top > points.release.scrollTop)) {interrupt(event); return}
          if (top < (reverse?.top ?? before.top)) {reverse = { eventMs: event.timeStamp, top }}
        }, options)
        node.addEventListener('touchend', event => {
          if (!isTouch(event)) {return}
          drag = reverse
          const released = event.changedTouches[0]
          if (!finger || released?.identifier !== finger.identifier || released.target !== finger.target || event.touches.length
            || !drag || node.scrollTop > drag.top || event.timeStamp < moveMs!) {interrupt(event)}
          points.release = sample(event)
        }, { ...options, once: true })

        let stopped: Awaited<ReturnType<typeof ui.read>> | undefined
        node.addEventListener('scrollend', event => {
          if (!event.isTrusted || event.target !== node) {return}
          const point = sample(event)
          // Same-frame events can predate the touchend callback. Compare creation times as well as delivery order.
          if (!before || moveMs === undefined || event.timeStamp < moveMs) {points.preMoveEnd = point}
          else if (!points.release || event.timeStamp < points.release.eventMs!) {points.preReleaseEnd = point}
          else if (reverse && event.timeStamp < reverse.eventMs) {points.staleEnd = point}
          else if (points.firstReversedEnd) {points.laterReversedEnd = point}
          else if (interruption || !reverse || point?.scrollTop !== reverse.top || point.scrollTop > points.release.scrollTop) {
            points.otherEnd = point
            interrupt(event)
          } else {
            points.firstReversedEnd = point
            line = point.line
            const message = node.querySelector('[data-testid="user-message"]')
            const id = message?.getAttribute('data-turn'), marker = message?.textContent?.slice(0, 32)
            const { offset, height, viewport, scrollTop } = point
            if (id && marker && line && offset !== null) {
              stopped = { id, marker, offset, height, viewport, gap: Math.round(height - viewport - scrollTop) }
            }
          }
        }, options)
        let held = true
        const record = (stage: TouchStage, user: Element | undefined, offset: number) => {
          if (stage === 'w40') {events.abort()}
          const point = sample(undefined, user, offset)
          if (stopped && line && held) {
            held = user?.getAttribute('data-turn') === stopped.id && user?.textContent?.slice(0, 32) === stopped.marker
              && Math.abs(stopped.offset - offset) <= 2 && point?.line?.box === line.box
              && Math.abs(point.line.lineOffset - line.lineOffset) <= 2
            if (!held) {points.firstMismatch = point}
          }
          if (stage === 'done') {return}
          if (stage === 'poll') {points.firstPoll ??= point}
          points[stage] = point
        }
        return { read, record, baseline: () => stopped, held: () => held, report: () => ({
          touchStartMs, moveMs, beforeTop: before?.top, drag, reverse, interrupted: Number(!!interruption), interruption,
          ...points, untilMs: performance.now(),
        }) }
      }, touch)
      if (finger) {
        await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0.15)] })
        for (const y of [0.35, 0.55, 0.7, 0.8, 0.85]) {
          await finger.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(y)] })
        }
        await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else {await page.mouse.wheel(0, -535)}

      const probe = touch ? hit : undefined
      const reply = page.getByTestId('assistant-text').last()
      try {
        await expect(reply).toContainText('w12')
        const before = (await hit.evaluate(state => state.read()))!
        expect(before).toBeDefined()
        expect(before.remaining).toBeGreaterThan(500)
        expect(await port.evaluate(node => node.scrollTop)).toBeLessThan(before.top)
        const saved = await ui.read(probe, 'w12')
        expect(saved.id).toBeTruthy()
        await expect(reply).toContainText('w40')
        const grown = await ui.read(probe, 'w40')
        let stopped = saved
        if (probe) {
          const baseline = await probe.evaluate(state => state.baseline?.())
          expect(baseline, 'the reverse touch scroll ended before w40').toBeDefined()
          stopped = baseline!
          expect(grown.height, 'the answer grew after scrollend').toBeGreaterThan(stopped.height)
        }
        expect(grown.height).toBeGreaterThan(saved.height)
        await ui.same(stopped, 'held the line after reversing', false, probe)
        if (probe) {expect(await probe.evaluate(state => state.held?.()), 'same Box and offset since scrollend').toBe(true)}
      } catch (error) {
        if (probe) {
          const report = await probe.evaluate(state => state.report?.()).catch(() => null)
          process.stderr.write(`touch reading: ${JSON.stringify(report)}\n`)
        }
        throw error
      }
      await expect(ui.jump).toHaveAttribute('data-streaming', 'true')
      await ui.jump.click()
      await ui.tail()
      await expect(reply).toContainText('w59')
      await ui.tail()
    })
  })
}

test.describe('touch session selection', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('keeps a reduced-motion row under a held finger from the first hit', async ({ page, baseURL }) => {
    const { create, turn } = await fixture(page, baseURL!)
    const title = `Dock inventory ${Date.now()}`
    const id = await create(title)
    await turn(id, 'count the ropes')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    const touch = await page.context().newCDPSession(page)
    const row = page.getByTestId('session-row').filter({ hasText: title })
    await page.getByTestId('sessions-trigger').tap()
    const point = await page.waitForFunction(label => {
      const button = Array.from(document.querySelectorAll('[data-testid="session-row"]')).find(node => node.textContent?.includes(label))
      if (!button) {return}
      const rect = button.getBoundingClientRect()
      const x = rect.x + rect.width / 2
      const y = rect.y + rect.height / 2
      if (button.contains(document.elementFromPoint(x, y))) {return { x, y, left: rect.left }}
    }, title)
    const { x, y, left } = (await point.jsonValue())!
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await page.evaluate(() => new Promise(resolve => {requestAnimationFrame(() => requestAnimationFrame(resolve))}))
    expect(new URL(page.url()).pathname).toBe('/')
    expect((await row.boundingBox())?.x).toBe(left)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForURL(`**/s/${id}`)
    await expect(page.getByTestId('assistant-text').last()).toContainText('count the ropes')
  })

  test('an interrupted visit keeps the reply unread until a real return to its end', async ({ page, baseURL }) => {
    const { api, create, turn } = await fixture(page, baseURL!)
    const a = await create('Packing')
    await turn(a, 'packing checklist')
    const harbour = `Harbour ${Date.now()}`
    const b = await create(harbour)
    await turn(b, 'four ropes missing')
    const friday = `Friday ${Date.now()}`
    const c = await create(friday)
    await turn(c, 'reserve the front row')
    const unread = async () => (await api.list()).sessions.find(item => item.id === b)?.result?.id
    const result = await unread()
    expect(result).toBeTruthy()
    const receipts: Array<string> = []
    page.on('request', request => {
      if (request.url().endsWith(`/sessions/${b}/result/ack`)) {receipts.push(request.postDataJSON().resultId)}
    })
    await page.goto(`/s/${a}`)
    await expect(page.getByTestId('assistant-text').last()).toContainText('packing checklist')
    const trigger = page.getByTestId('sessions-trigger')
    const row = (title: string) => page.getByTestId('session-row').filter({ hasText: title })
    const touch = await page.context().newCDPSession(page)
    const box = (await trigger.boundingBox())!
    await trigger.tap()
    await row(harbour).tap()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    await expect(page.getByTestId('assistant-text').last()).toContainText('four ropes missing')
    await expect(page.getByTestId('sessions-sheet')).toBeHidden()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await row(friday).tap()
    await expect(page.getByTestId('assistant-text').last()).toContainText('reserve the front row')
    expect(receipts).toEqual([])
    expect(await unread()).toBe(result)
    await trigger.tap()
    await row(harbour).tap()
    await expect(page.getByTestId('assistant-text').last()).toContainText('four ropes missing')
    await expect.poll(unread).toBeUndefined()
    expect(receipts).toEqual([result])
  })
})

test.describe('touch session selection boundaries', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('a mouse press behind the retreating sheet cannot open the model picker, even if released later', async ({ page, baseURL }) => {
    const { create, turn } = await fixture(page, baseURL!)
    const a = await create('Old shift')
    await turn(a, 'yesterday')
    const title = `Next shift ${Date.now()}`
    const b = await create(title)
    await turn(b, 'tomorrow')
    await page.clock.install()
    await page.goto(`/s/${a}`)
    const model = page.getByTestId('model-button')
    await expect(model).toBeEnabled()
    const box = (await model.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.getByTestId('sessions-trigger').click()
    const row = page.getByTestId('session-row').filter({ hasText: title })
    await row.hover()
    await page.mouse.down()
    // Hold both the SDK's exit fallback timer and the native slide before another mouse command can race them.
    await page.clock.pauseAt(Date.now() + test.info().timeout)
    const sheet = page.getByTestId('sessions-sheet')
    const exit = await sheet.evaluateHandle(node => {
      let slide: Animation
      const observer = new MutationObserver(() => {
        observer.disconnect()
        slide = node.getAnimations()[0]
        slide.pause()
        slide.currentTime = Number(slide.effect!.getComputedTiming().duration) / 10
      })
      observer.observe(node, { attributeFilter: ['data-ending-style'] })
      let hit: Record<string, boolean> | undefined
      window.addEventListener('pointerdown', event => {
        const { left, right, top, bottom } = node.getBoundingClientRect()
        const button = document.querySelector('button[data-testid="model-button"]:enabled')
        hit = {
          mouse: event.isTrusted && event.pointerType === 'mouse',
          model: !!button && event.composedPath().includes(button) && !button.closest('[inert], [aria-disabled="true"]'),
          exiting: node.hasAttribute('data-ending-style') && slide?.playState === 'paused' && left < 0,
          covered: node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
            event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom,
        }
      }, { capture: true, once: true })
      return { hit: () => hit, resume: () => slide.play() }
    })
    await page.mouse.up()
    await expect(page.getByTestId('assistant-text').last()).toContainText('tomorrow')
    await page.mouse.move(x, y)
    await page.mouse.down()
    expect(await exit.evaluate(state => state.hit())).toEqual({ mouse: true, model: true, exiting: true, covered: true })
    await exit.evaluate(state => state.resume())
    await page.clock.resume()
    await expect(sheet).toBeHidden()
    await page.mouse.up()
    await expect(page.getByTestId('assistant-text').last()).toContainText('tomorrow')
    const search = page.getByRole('combobox', { name: 'Search models' })
    await expect(search).toBeHidden()
    await page.mouse.click(x, y)
    await expect(search).toBeVisible()
    await expect(search).toBeFocused()
  })

  test('usage covering the end of a reply defers its receipt until dismissal without scrolling', async ({ page, baseURL }) => {
    const { create, turn, api } = await fixture(page, baseURL!)
    const id = await create('Delivery desk')
    await turn(id, 'inventory')
    const unread = async () => (await api.list()).sessions.find(item => item.id === id)?.result?.id
    await page.goto(`/s/${id}`)
    await expect.poll(unread).toBeUndefined()
    await page.getByTestId('context-usage').click()
    await turn(id, `Delivery\n${'✓\n'.repeat(12)}four ropes missing`)
    const answer = page.getByTestId('assistant-text').last()
    await expect(answer).toContainText('four ropes missing')
    await expect(page.getByRole('dialog')).toBeVisible()
    const hits = await answer.evaluate(async node => {
      await new Promise(resolve => {requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))})
      const range = document.createRange()
      range.selectNodeContents(node)
      const last = Array.from(range.getClientRects()).at(-1)!
      const y = last.y + last.height / 2
      return [last.left + 1, last.right - 1].map(x => node.contains(document.elementFromPoint(x, y)))
    })
    expect(hits).toEqual([true, false])
    expect(await unread()).toBeTruthy()
    await page.keyboard.press('Escape')
    await expect.poll(unread).toBeUndefined()
  })
})

test('keeps the first turn selected on the map while the reply streams', async ({ page, baseURL }) => {
  const { create, turn, api } = await fixture(page, baseURL!)
  const id = await create('Reviewing the first turn')
  await turn(id, `First turn ${line.repeat(30)}`)
  const ui = thread(page)
  await page.goto(`/s/${id}`)
  await ui.ready(id, 'First turn')
  await api.prompt(id, { text: 'Continue [[slow]]' })
  const reply = page.getByTestId('assistant-text').last()
  await expect(reply).toContainText('w2 ')
  await ui.tail()
  await page.getByRole('button', { name: 'Go to message 1', exact: true }).click()
  await expect(ui.jump).toHaveAttribute('data-streaming', 'true')
  await expect.poll(async () => (await ui.read()).offset).toBe(8)
  const saved = await ui.read()
  expect(saved.marker).toContain('First turn')
  await expect(reply).toContainText('w25 ')
  await ui.same(saved, 'still reading the first turn')
  await page.getByTestId('stop-button').click()
})
