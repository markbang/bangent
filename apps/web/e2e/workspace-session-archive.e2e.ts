import { writeFileSync } from 'node:fs'
import type { Client, SessionListPage } from '@bangent/sdk'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import { z } from 'zod'
import { ownerClient } from './owner-client'

const title = '西码头交接 · Confirm the morning ferry'
const titles = Array.from({ length: 68 }, (_, i) => `Pier ${i + 1} · 明早出发前核对潮位和靠泊时间`)
const cursors = [null, 'second', 'third']

async function seedArchive(api: Client, project: string) {
  // A full, real archive page, even in a fresh run with no other tests.
  for (let day = 1; day < 30; day++) {
    const { id } = await api.sessions.create({ project })
    await api.sessions.rename(id, `航行记录 · Day ${day}`)
    await api.sessions.setArchived(id, true)
  }
  const { id } = await api.sessions.create({ project })
  await api.sessions.rename(id, title)
  await api.sessions.prompt(id, { text: title })
  await expect.poll(async () => (await api.sessions.get(id)).view.resultId).toBeTruthy()
  expect(await api.sessions.setArchived(id, true)).toMatchObject({ id, title, archived: true })
  return id
}

async function livePages(page: Page, project: string, archivedCount: number, gates: Array<Promise<void>>) {
  const asked: Array<string | null> = []
  const now = Date.now()
  // Control only the ordinary pages of this test's project, never the archive, counts or stream.
  await page.route(({ pathname, searchParams: query }) => pathname === '/api/sessions' &&
    query.get('scope') === project && query.get('limit') === '30' && !query.has('archived') && !query.has('q'), async route => {
    const cursor = new URL(route.request().url()).searchParams.get('before')
    asked.push(cursor)
    const index = cursors.indexOf(cursor)
    if (index < 0) {return route.abort()}
    if (index > 0) {await gates[index - 1]}
    const start = index * 30
    const sessions = titles.slice(start, start + 30).map((label, i) => ({
      id: `pier-${start + i}`, project, title: label, hasMessages: true, running: false, updatedAt: now - (start + i + 1) * 60_000,
    }))
    const json: SessionListPage = { sessions, nextCursor: cursors[index + 1] ?? null, counts: { [project]: titles.length }, archivedCount }
    await route.fulfill({ json })
  })
  return asked
}

async function capture(area: Locator, name: string) {
  const path = test.info().outputPath(`${name}.png`)
  await area.page().screenshot({ path, clip: (await area.boundingBox())! })
  await test.info().attach(name, { path, contentType: 'image/png' })
}

async function target(control: Locator) {
  const size = await control.evaluate(node => {
    const { x, y, width, height } = node.getBoundingClientRect()
    return { width, height, hit: node.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }
  })
  expect(size.hit).toBe(true)
  expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44)
  expect(size.overflow).toBe(0)
  return size
}

/** Count whole, reachable rows, not the height of a potentially clipped list. */
async function room(list: Locator, minimum: number) {
  const space = await list.evaluate(node => {
    const rows = Array.from(node.querySelectorAll('[data-testid="session-row"]'))
    const visible = rows.flatMap(row => {
      const { x, top, bottom, width, height } = row.getBoundingClientRect()
      const center = x + width / 2
      return [top + 1, bottom - 1].every(y => row.contains(document.elementFromPoint(center, y)))
        ? [{ x: center, y: top + height / 2, width, height }] : []
    })
    let overflow = 0
    for (let parent: Element | null = node; parent; parent = parent.parentElement) {
      overflow = Math.max(overflow, parent.scrollWidth - parent.clientWidth)
    }
    return { count: rows.length, visible: visible.length, overflow, point: visible[Math.floor(visible.length / 2)],
      smallest: Math.min(...visible.map(box => Math.min(box.width, box.height))) }
  })
  expect(space.visible).toBeGreaterThanOrEqual(minimum)
  expect(space.smallest).toBeGreaterThanOrEqual(44)
  expect(space.overflow).toBe(0)
  return space
}

async function reachEnd(list: Locator, asked: Array<string | null>, index: number) {
  const rows = list.getByTestId('session-row')
  const more = list.getByTestId('session-list-more')
  await expect(rows).toHaveCount(index * 30)
  await expect(more).toBeAttached()
  await expect(more).not.toBeInViewport()
  await expect(rows.last()).not.toBeInViewport()
  const before = await room(list, 4)
  const mouse = list.page().mouse
  await mouse.move(before.point.x, before.point.y)
  const wheel = async (distance: number) => {
    const input = await list.evaluateHandle(node => {
      const result = { wheel: false, scroll: false }
      node.addEventListener('wheel', event => {result.wheel = event.isTrusted}, { passive: true, once: true })
      document.addEventListener('scroll', event => {
        let scroller: Element | null = node
        while (scroller && scroller !== event.target) {scroller = scroller.parentElement}
        result.scroll = event.isTrusted && scroller !== null && scroller.contains(node) && scroller.scrollTop > 0
      }, { capture: true, once: true })
      return result
    })
    await mouse.wheel(0, distance)
    await expect.poll(() => input.jsonValue()).toEqual({ wheel: true, scroll: true })
    return input.jsonValue()
  }
  const partial = await wheel(120)
  await expect(more).not.toBeInViewport()
  expect(asked).toEqual(cursors.slice(0, index))
  const end = await wheel(5000)
  await expect(rows.last()).toBeInViewport({ ratio: 0.99 })
  await expect(more).toBeInViewport()
  await expect.poll(() => asked).toEqual(cursors.slice(0, index + 1))
  return { before, partial, end, bottom: await room(list, 4) }
}

async function watchPress(toggle: Locator) {
  const probe = await toggle.evaluateHandle((button, labels) => {
    const rail = button.closest('aside, [data-testid="sessions-sheet"]')!
    const start = button.getBoundingClientRect()
    const x = start.x + start.width / 2, y = start.y + start.height / 2
    let drift = 0, misses = 0, frame = 0
    const measure = () => {
      const rect = button.getBoundingClientRect()
      drift = Math.max(drift, Math.abs(rect.x - start.x), Math.abs(rect.y - start.y),
        Math.abs(rect.width - start.width), Math.abs(rect.height - start.height))
      if (!button.contains(document.elementFromPoint(x, y))) {misses++}
    }
    const watch = () => {measure(); frame = requestAnimationFrame(watch)}
    const types = ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'click'] as const
    const rows = () => Array.from(rail.querySelectorAll('[data-testid="session-list"] [data-testid="session-row"]'))
    type PointerSample = Event & Pick<PointerEvent, 'pointerId' | 'pointerType'>
    const hasPointerIdentity = (event: Event): event is PointerSample =>
      'pointerId' in event && typeof event.pointerId === 'number' && 'pointerType' in event && typeof event.pointerType === 'string'
    const record = (phase: typeof types[number] | 'appended', event?: Event) => {
      measure()
      const live = rows()
      const expanded = button.getAttribute('aria-expanded')
      const pointer = event && hasPointerIdentity(event) ? event.pointerType : undefined
      return { phase, ms: performance.now(), eventMs: event?.timeStamp, trusted: event?.isTrusted,
        count: live.length, ordered: live.every((row, i) => row.textContent?.startsWith(labels[i])), drift, misses,
        expanded: expanded === 'true' || expanded === 'false' ? expanded : 'unknown',
        hit: event ? event.isTrusted && event.composedPath().includes(button) : undefined,
        pointer: pointer === 'mouse' || pointer === 'touch' || pointer === 'pen' ? pointer : undefined }
    }
    const events: Array<ReturnType<typeof record>> = []
    const pressed = Promise.withResolvers<void>()
    const appended = Promise.withResolvers<void>()
    const observer = new MutationObserver(() => {
      if (rows().length !== 60) {return}
      observer.disconnect()
      events.push(record('appended'))
      appended.resolve()
    })
    let down: PointerSample | undefined
    let heldMs: number | undefined
    const stop = new AbortController()
    for (const type of types) {
      window.addEventListener(type, event => {
        events.push(record(type, event))
        if (type === 'pointerdown') {
          if (event.isTrusted && hasPointerIdentity(event)) {down = event}
          observer.observe(rail, { childList: true, subtree: true })
          watch()
          pressed.resolve()
        } else if (type === 'pointerup' || type === 'pointercancel') {
          cancelAnimationFrame(frame)
          if (down && event.isTrusted && hasPointerIdentity(event) && event.pointerId === down.pointerId && event.pointerType === down.pointerType) {
            if (type === 'pointerup' && event.timeStamp >= down.timeStamp) {heldMs = event.timeStamp - down.timeStamp}
            down = undefined
          }
        }
      }, { capture: true, signal: stop.signal })
    }
    return {
      x, y, pressed: pressed.promise, appended: appended.promise,
      snapshot: () => ({ events, heldMs, durationAvailable: heldMs !== undefined }),
      finish: () => {stop.abort(); observer.disconnect(); cancelAnimationFrame(frame)},
    }
  }, titles)
  const point = await probe.evaluate(({ x, y }) => ({ x, y }))
  const read = (phase: 'pressed' | 'appended' | 'finish') => probe.evaluate(async (p, stage) => {
    if (stage === 'finish') {p.finish()} else {await (stage === 'pressed' ? p.pressed : p.appended)}
    return p.snapshot()
  }, phase)
  let latest: Awaited<ReturnType<typeof read>> | undefined
  let complete = false
  return {
    point,
    async wait(phase: 'pressed' | 'appended') {
      // One event-backed read; keep the native assertion deadline without polling the DOM between inputs.
      const observed = read(phase)
      await expect.poll(() => observed).toBeDefined()
      latest = await observed
      return latest.events
    },
    async finish() {
      if (!complete || !latest) {latest = await read('finish'); complete = true}
      return { point, ...latest }
    },
    report: () => ({ point, complete, ...(latest ?? { durationAvailable: false }) }),
  }
}

async function openDuringAppend(toggle: Locator, live: Locator, touch: boolean, release: () => void, reads: Array<Request>,
  probe: Awaited<ReturnType<typeof watchPress>>) {
  const page = toggle.page()
  const finger = touch ? await page.context().newCDPSession(page) : null
  const { point } = probe
  if (finger) {await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })}
  else {await page.mouse.move(point.x, point.y); await page.mouse.down()}
  const pointer = touch ? 'touch' : 'mouse'
  expect(await probe.wait('pressed')).toMatchObject([
    { phase: 'pointerdown', pointer, hit: true, count: 30, expanded: 'false' },
  ])
  release()
  const appended = await probe.wait('appended')
  expect(appended.find(event => event.phase === 'appended')).toMatchObject({ count: 60, ordered: true, expanded: 'false' })
  expect(reads).toHaveLength(0)
  if (finger) {await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })}
  else {await page.mouse.up()}
  await expect(live.getByTestId('session-row')).toHaveCount(60)
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const click = await probe.finish()
  const { events } = click
  expect(events).toMatchObject([
    { phase: 'pointerdown', count: 30 }, { phase: 'appended', count: 60, expanded: 'false' },
    { phase: 'pointerup', count: 60, pointer, hit: true }, { phase: 'click', count: 60, hit: true },
  ])
  for (const event of events) {
    expect(event.ordered).toBe(true)
    expect(event.misses).toBe(0)
    expect(event.drift).toBeLessThan(1)
  }
  return click
}

for (const mobile of [false, true]) {
  test.describe(mobile ? '390x844 touch drawer' : '1440x900 touch-capable desktop', () => {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }
    test.use({ viewport, isMobile: mobile, hasTouch: true, locale: mobile ? 'zh-CN' : 'en-US', colorScheme: mobile ? 'dark' : 'light' })

    let observation: Awaited<ReturnType<typeof watchPress>> | undefined
    let close: (() => Promise<void>) | undefined
    let remove: (() => Promise<void>) | undefined

    // Independent teardown steps keep the first failure, even if the renderer or cleanup also fails.
    test.afterEach(async () => {await observation?.finish()})
    test.afterEach(async () => {
      const path = test.info().outputPath('archive-press-events.json')
      writeFileSync(path, JSON.stringify(observation?.report() ?? { complete: false, durationAvailable: false }))
      await test.info().attach('archive-press-events', { path, contentType: 'application/json' })
    })
    test.afterEach(async () => {await close?.()})
    test.afterEach(async () => {await remove?.()})

    test('one archive press spans a live page append and opens a chat for banner restore', async ({ page, context, baseURL }) => {
      const api = await ownerClient(context, baseURL!)
      const project = await api.createProject({ name: `Ferry-${crypto.randomUUID().slice(0, 8)}` })
      remove = () => api.deleteProject(project.id)
      const reads: Array<Request> = []
      page.on('request', request => {
        const url = new URL(request.url())
        if (request.method() === 'GET' && url.pathname === '/api/sessions' && url.searchParams.get('archived') === '1') {reads.push(request)}
      })
      const press = (control: Locator) => mobile ? control.tap() : control.click()
      const rail = mobile ? page.getByTestId('sessions-sheet') : page.locator('aside')
      const live = rail.getByTestId('session-list')
      const archive = rail.getByTestId('archived-session-list')
      const toggle = rail.getByTestId('archived-toggle')
      const row = archive.getByTestId('session-row').filter({ hasText: title })
      const restore = archive.getByTestId('archived-row-item').filter({ hasText: title }).getByTestId('restore-archived-session')
      const banner = page.getByTestId('archived-banner')
      const action = banner.getByTestId('restore-active-session')
      const trigger = page.getByTestId('sessions-trigger')
      const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
      close = async () => {
        for (const gate of gates) {gate.resolve()}
        await page.close()
      }
      await test.step('Open the archive during live pagination and restore the chat', async () => {
        const id = await seedArchive(api, project.id)
        const { archivedCount } = await api.sessions.list({ limit: 1 })
        const asked = await livePages(page, project.id, archivedCount, gates.map(gate => gate.promise))
        await page.goto(`/?project=${project.id}`)
        if (mobile) {await trigger.tap()}
        await expect(rail.getByTestId('scope-trigger')).toHaveText(project.name)
        await expect(live.getByTestId('session-row').first()).toContainText(titles[0])
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await rail.evaluate(async node => {await document.fonts.ready; await Promise.allSettled(node.getAnimations().map(animation => animation.finished))})
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
        await capture(rail, '01-first-page')
        const first = await reachEnd(live, asked, 1)
        await live.getByTestId('session-row').last().focus()
        await page.keyboard.press('Tab')
        await expect(toggle).toBeFocused()
        await expect(toggle).toBeInViewport({ ratio: 0.99 })
        const closed = await target(toggle)
        await capture(rail, '02-waiting-at-bottom')
        observation = await watchPress(toggle)
        const click = await openDuringAppend(toggle, live, mobile, gates[0].resolve, reads, observation)
        await expect(row).toBeInViewport({ ratio: 0.99 })
        expect(reads).toHaveLength(1)
        const response = await reads[0].response()
        if (!response) {throw new Error('No response to archive read')}
        expect(response.status()).toBe(200)
        const payload: unknown = await response.json()
        const result: SessionListPage = z.object({
          sessions: z.array(z.object({
            id: z.string().min(1), title: z.string(), project: z.string().min(1), archived: z.literal(true),
            hasMessages: z.boolean(), running: z.boolean(), updatedAt: z.number(),
            shared: z.literal(true).optional(), waiting: z.literal(true).optional(),
            result: z.object({ id: z.string().min(1), outcome: z.enum(['reply', 'error']) }).optional(),
          })).min(1),
          nextCursor: z.string().nullable(), counts: z.record(z.string(), z.number()), archivedCount: z.number(),
        }).parse(payload)
        expect(result.sessions[0]).toMatchObject({ id, title, archived: true, project: project.id })
        const open = await target(toggle)
        const archivedRow = await target(row)
        const rowRestore = await target(restore)
        const expanded = await room(archive, 2)
        await capture(rail, '03-expanded-after-append')
        await page.mouse.move(expanded.point.x, expanded.point.y)
        await page.mouse.wheel(0, 180)
        await expect(row).not.toBeInViewport()
        await capture(rail, '04-archive-scroll')
        await page.mouse.wheel(0, -5000)
        await expect(row).toBeInViewport({ ratio: 0.99 })
        const second = await reachEnd(live, asked, 2)
        await capture(rail, '04b-live-page-two')
        gates[1].resolve()
        const rows = live.getByTestId('session-row')
        await expect(rows).toHaveCount(titles.length)
        await expect(rows).toContainText(titles)
        await expect(live.getByTestId('session-list-more')).toHaveCount(0)
        expect(asked).toEqual(cursors)
        await rows.last().focus()
        for (const control of [toggle, row, restore]) {
          await page.keyboard.press('Tab')
          await expect(control).toBeFocused()
          await expect(control).toBeInViewport({ ratio: 0.99 })
        }
        const third = await room(live, 4)
        await capture(rail, '05-live-page-three')
        await press(row)
        await expect(page).toHaveURL(`/s/${id}`)
        await expect(banner).toBeVisible()
        await expect(page.getByTestId('assistant-text').last()).toContainText(title)
        if (mobile) {await expect(rail).toBeHidden()}
        const bannerRestore = await target(action)
        await capture(page.locator('main'), '06-archived-chat')
        const [patch] = await Promise.all([
          page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `/api/sessions/${id}`),
          press(action),
        ])
        expect(patch.status()).toBe(200)
        expect(patch.request().postDataJSON()).toEqual({ archived: false })
        await expect(banner).toHaveCount(0)
        expect((await api.sessions.get(id)).session.archived).toBeUndefined()
        await capture(page.locator('main'), '07-restored-chat')
        if (mobile) {await trigger.tap()}
        await expect(live.getByTestId('session-row').filter({ hasText: title })).toBeVisible()
        await expect(row).toHaveCount(0)
        const path = test.info().outputPath('archive-press.json')
        writeFileSync(path, JSON.stringify({ viewport, first, closed, click, open, archivedRow, rowRestore, expanded, second, third, bannerRestore,
          livePages: asked.length, archiveStatus: response.status(), restoredStatus: patch.status() }))
        await test.info().attach('archive-press', { path, contentType: 'application/json' })
      })
    })
  })
}
