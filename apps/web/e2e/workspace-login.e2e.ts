import { writeFile } from 'node:fs/promises'
import { createClient } from '@bangent/sdk'
import { expect, test } from '@playwright/test'
import type { BrowserContext, Page, Route } from '@playwright/test'
import { loginOwner, ownerClient, signInAgain, watchRetirement } from './owner-client'

test.use({ storageState: { cookies: [], origins: [] } })

async function login(context: BrowserContext, baseURL: string) {
  await loginOwner(context, baseURL)
}

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const editor = (page: Page) => page.getByTestId('composer-input')
const reference = (page: Page) => page.getByRole('button', { name: 'Remove reference to README.md' })

async function draft(page: Page) {
  await page.goto('/?project=app')
  await editor(page).fill('@READ')
  await page.getByRole('option', { name: 'README.md', exact: true }).click()
  await addDraft(page)
}

async function addDraft(page: Page) {
  await page.getByTestId('attach-input').setInputFiles({ name: 'original.png', mimeType: 'image/png', buffer: image })
  await editor(page).fill('Edited before leaving')
  await expect(reference(page)).toBeVisible()
}

function submissions(page: Page) {
  const paths: Array<string> = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (['POST', 'PATCH'].includes(request.method()) && pathname.startsWith('/api/sessions')) {paths.push(pathname)}
  })
  return paths
}

test.beforeEach(async ({ context, baseURL }) => login(context, baseURL!))

test('a 204 read acknowledgement clears the reminder without reporting a failure', async ({ page }) => {
  let failures = 0
  page.on('console', message => {if (message.text().includes('Marking a chat result as read failed')) {failures++}})
  await page.goto('/?project=app')
  await editor(page).fill('Read this reply')
  const receipt = page.waitForResponse('**/result/ack')
  await page.getByTestId('send-button').click()
  expect((await receipt).status()).toBe(204)
  await expect(page.getByTestId('assistant-text').last()).toContainText('Read this reply')
  await expect(page.locator('aside [aria-current="page"]')).not.toContainText('New reply')
  expect(failures).toBe(0)
})

test('a result at the reading edge waits for login confirmation but not a second visit', async ({ page, context }) => {
  const { sessions } = createClient({ fetch: async url => {
    const response = await context.request.get(url)
    return new Response(await response.text(), { status: response.status() })
  } })
  await page.goto('/?project=app')
  await editor(page).fill('Check the final line [[slow]]')
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('assistant-text').last()).toContainText('w0')
  const id = new URL(page.url()).pathname.split('/').at(-1)!
  const unread = async () => (await sessions.list()).sessions.find(item => item.id === id)?.result?.id
  const row = page.locator('aside [aria-current="page"]')
  const receipts: Array<string> = []
  page.on('request', request => {
    if (request.url().endsWith(`/sessions/${id}/result/ack`)) {receipts.push(request.postDataJSON().resultId)}
  })
  const release = Promise.withResolvers<void>()
  await page.route('**/api/auth/me', async route => {await release.promise; await route.continue()})
  let result: string | undefined
  try {
    const requested = page.waitForRequest('**/api/auth/me')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await requested
    await expect(editor(page)).toBeVisible()
    await expect.poll(unread, { timeout: 15_000 }).toBeTruthy()
    result = await unread()
    await expect(row).toContainText('New reply')
    await expect(page.getByTestId('assistant-text').last()).toContainText('w59')
    expect(receipts).toEqual([])
  } finally {release.resolve()}
  await expect(editor(page)).toBeVisible()
  await expect.poll(unread).toBeUndefined()
  await expect(row).not.toContainText('New reply')
  expect(receipts).toEqual([result])
})

async function restorePage(page: Page) {
  const confirmed = page.waitForResponse('**/api/auth/me')
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  expect((await confirmed).status()).toBe(200)
  await expect(page.locator('body')).not.toHaveAttribute('data-workspace-paused', '')
  await expect(editor(page)).toBeVisible()
}

for (const claimed of [false, true]) {
  test(`leaving after a receipt ${claimed ? 'keeps the edited draft' : 'clears an unclaimed draft'}`, async ({ page }) => {
    await page.goto('/?project=app')
    await editor(page).fill('[[project_default: {"action":"add","text":"Use the side gate"}]]')
    await page.getByTestId('send-button').click()
    await expect(page.getByTestId('ask-no')).toBeVisible()
    await draft(page)
    await page.getByRole('button', { name: /^Needs input \d+$/ }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByTestId('ask-no').press('Enter')
    await expect(dialog).toContainText('Response received.')
    await dialog.getByRole('button', { name: 'Back to chat' }).press('Enter')
    await expect(page.getByTestId('assistant-message').last()).toContainText('Not confirmed')
    if (!claimed) {await restorePage(page)}
    await page.goBack()
    await expect(page.getByTestId('project-picker')).toHaveText('app')
    if (claimed) {
      await expect(editor(page)).toHaveValue('Edited before leaving')
      await editor(page).fill('Edited again')
      await restorePage(page)
    }
    await expect(editor(page)).toHaveValue(claimed ? 'Edited again' : '')
    await expect(reference(page)).toHaveCount(claimed ? 1 : 0)
    await expect(page.getByTestId('attachment-name')).toHaveText(claimed ? ['original.png'] : [])
  })
}

test('a failed file lookup does not interrupt editing or require another login check', async ({ page }) => {
  await page.goto('/?project=app')
  await expect(page.getByTestId('project-picker')).toHaveText('app')
  let checks = 0
  page.on('request', request => {if (request.url().endsWith('/api/auth/me')) {checks++}})
  await page.route(url => url.pathname.endsWith('/files') && url.searchParams.has('q'),
    route => route.fulfill({ status: 503, json: { error: { code: 'pi-unavailable', message: 'Temporarily unavailable' } } }), { times: 1 })
  await editor(page).fill('@READ')
  await expect(page.getByText('Temporarily unavailable')).toBeVisible()
  await page.keyboard.type('ME')
  await expect(editor(page)).toHaveValue('@README')
  expect(checks).toBe(0)
})

test('moving focus into an HTML preview and back stays within the same workspace', async ({ page }) => {
  await page.goto('/?project=app')
  await editor(page).fill('[[write: focus.html|<h1>Review this page</h1>]]')
  await page.getByTestId('send-button').click()
  await page.getByRole('button', { name: 'focus.html', exact: true }).first().click()
  await editor(page).fill('Review draft')
  let checks = 0
  page.on('request', request => {if (request.url().endsWith('/api/auth/me')) {checks++}})
  await page.frameLocator('iframe[title="focus.html"]').getByRole('heading').click()
  await expect(editor(page)).toBeVisible()
  await editor(page).press('End')
  await page.keyboard.type('!')
  await expect(editor(page)).toHaveValue('Review draft!')
  expect(checks).toBe(0)
})

test('an interrupted private defaults action does not continue after login confirmation', async ({ page }) => {
  await page.goto('/?project=app')
  const waiting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let reads = 0
  page.on('request', request => {if (request.url().includes('/project-defaults?')) {reads++}})
  await page.route('**/api/sessions', async route => {
    if (route.request().method() !== 'POST') {return route.continue()}
    const response = await route.fetch()
    waiting.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  try {
    await page.getByRole('button', { name: 'Memory & preferences' }).click()
    await page.getByRole('button', { name: 'Private defaults' }).click()
    await waiting.promise
    await restorePage(page)
  } finally {release.resolve()}
  const retry = page.getByRole('button', { name: 'Check current preferences' })
  await expect(retry).toBeVisible()
  expect(reads).toBe(0)
  await retry.click()
  await expect.poll(() => reads).toBe(1)
})

const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) })

async function observeReturn(page: Page) {
  return editor(page).evaluateHandle((input: HTMLTextAreaElement) => {
    const port = document.querySelector<HTMLElement>('[data-testid="transcript-scroll"]')!
    const message = document.querySelector<HTMLElement>('[data-testid="assistant-text"]')!
    const current = document.querySelector<HTMLElement>('aside [aria-current="page"]')!
    const attachment = document.querySelector<HTMLElement>('[data-testid="attachment-name"]')!
    const reference = document.querySelector<HTMLElement>('[aria-label="Remove reference to README.md"]')!
    const nodes = { main: document.querySelector('main')!, aside: document.querySelector('aside')!, port, message, current, input, reference, attachment }
    const snapshot = () => ({
      title: document.title, text: message.innerText, row: current.innerText, file: attachment.innerText,
      value: input.value, selection: [input.selectionStart, input.selectionEnd, input.selectionDirection],
      focused: document.activeElement === input, top: port.scrollTop, inert: document.body.inert,
      hidden: Object.entries(nodes).filter(([, node]) => !node.isConnected || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map(([name]) => name),
    })
    const initial = snapshot()
    const expected = JSON.stringify(initial)
    const stages: Array<string> = []
    let firstChange: { stage: string; state: typeof initial } | undefined
    let frames = 0
    const sample = (stage: string) => {
      const state = snapshot()
      if (!firstChange && JSON.stringify(state) !== expected) {firstChange = { stage, state }}
    }
    const record = (stage: string) => {stages.push(stage); sample(stage)}
    const observer = new MutationObserver(() => sample('mutation'))
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
    let frame: number
    const tick = () => {frames++; sample('frame'); frame = requestAnimationFrame(tick)}
    tick()
    return {
      leave() {
        window.dispatchEvent(new Event('blur'))
        record('blur')
        for (const value of ['hidden', 'visible']) {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value })
          Object.defineProperty(document, 'hidden', { configurable: true, value: value === 'hidden' })
          document.dispatchEvent(new Event('visibilitychange'))
          record(value)
        }
        Reflect.deleteProperty(document, 'visibilityState')
        Reflect.deleteProperty(document, 'hidden')
      },
      focus() {window.dispatchEvent(new Event('focus')); record('focus')},
      pending() {record('pending')},
      finish() {
        record('confirmed')
        observer.disconnect()
        cancelAnimationFrame(frame)
        return { stages, frames, initial, firstChange }
      },
    }
  })
}

test('returning to the same tab never conceals the transcript or disturbs the editor during verification', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/?project=app')
  await expect(page.getByTestId('model-button')).toHaveText('Fake 1 · fake')
  await editor(page).fill('Packing list\n' + 'Check the exhibit labels.\n'.repeat(60))
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('assistant-text')).toContainText('ack: Packing list')
  await expect(page.locator('aside [aria-current="page"]')).toContainText('Packing list')
  await expect(page).toHaveTitle(/Packing list/)
  await editor(page).fill('Check the gallery number.\n'.repeat(40))
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('assistant-text').last()).toContainText('ack: Check the gallery number.')
  await page.getByRole('button', { name: 'Open files' }).click()
  await page.getByRole('button', { name: 'README.md', exact: true }).click()
  await page.getByRole('button', { name: 'Reference in message' }).click()
  const saved = page.waitForResponse(response => response.url().endsWith('/draft') && response.request().postData()?.includes('Edited before leaving') === true)
  await addDraft(page)
  expect((await saved).ok()).toBe(true)
  await editor(page).evaluate((node: HTMLTextAreaElement) => {node.focus(); node.setSelectionRange(2, 7, 'backward')})
  const reply = page.getByTestId('assistant-text').first()
  await reply.evaluate(node => node.scrollIntoView({ block: 'center' }))
  await expect(page.getByTestId('jump-to-latest')).toBeVisible()
  await expect(reply).toBeInViewport()
  const top = await page.getByTestId('transcript-scroll').evaluate(node => node.scrollTop)
  expect(top).toBeGreaterThan(0)
  await shot(page, 'before')
  const writes = submissions(page)
  const observer = await observeReturn(page)
  const pending = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let checks = 0
  await page.route('**/api/auth/me', async route => {
    checks++
    const response = await route.fetch()
    pending.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  const confirmed = page.waitForResponse('**/api/auth/me')
  try {
    await observer.evaluate(state => state.leave())
    await pending.promise
    await observer.evaluate(state => state.focus())
    await shot(page, 'pending')
    await page.keyboard.press('Enter')
    await observer.evaluate(state => state.pending())
  } finally {release.resolve()}
  expect((await confirmed).status()).toBe(200)
  await expect(page.locator('body')).not.toHaveAttribute('data-workspace-paused', '')
  await shot(page, 'confirmed')
  const report = await observer.evaluate(state => state.finish())
  await writeFile(test.info().outputPath('continuity.json'), JSON.stringify(report, null, 2))
  expect(report.initial).toMatchObject({ focused: true, top, hidden: [], selection: [2, 7, 'backward'], value: 'Edited before leaving', file: 'original.png' })
  expect(report.stages).toEqual(['blur', 'hidden', 'visible', 'focus', 'pending', 'confirmed'])
  expect(report.frames).toBeGreaterThan(1)
  expect(report.firstChange).toBeUndefined()
  await expect(editor(page)).toBeFocused()
  await expect(reference(page)).toBeVisible()
  await expect(page.getByTestId('attachment-name')).toHaveText('original.png')
  expect(checks).toBe(1)
  expect(writes).toEqual([])
})

test('a restored history entry keeps its open palette through one background check', async ({ page }) => {
  await draft(page)
  await page.keyboard.press('Control+k')
  const command = page.getByTestId('command-input')
  await command.fill('private search')
  const title = await page.title()
  const release = Promise.withResolvers<void>()
  let checks = 0
  await page.route('**/api/auth/me', async route => {checks++; await release.promise; await route.continue()})
  const confirmed = page.waitForResponse('**/api/auth/me')
  const pending = page.waitForRequest('**/api/auth/me')
  const stable = async () => {
    await expect(page).toHaveTitle(title)
    await expect(command).toBeFocused()
    await expect(command).toHaveValue('private search')
    await expect(editor(page)).toHaveValue('Edited before leaving')
    await expect(page.getByTestId('attachment-name')).toBeVisible()
  }
  try {
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    await stable()
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await pending
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.keyboard.press('Escape')
    await stable()
    await shot(page, 'palette-pending')
  } finally {release.resolve()}
  expect((await confirmed).status()).toBe(200)
  await expect(page.locator('body')).not.toHaveAttribute('data-workspace-paused', '')
  await stable()
  expect(checks).toBe(1)
  await page.keyboard.press('Escape')
  await expect(command).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(command).toBeHidden()
  await expect(reference(page)).toBeVisible()
})

async function setOnlineHint(page: Page, value: boolean) {
  await page.evaluate(hint => {Object.defineProperty(navigator, 'onLine', { configurable: true, value: hint })}, value)
}

async function retryAtReadingPosition(page: Page, via: 'keyboard' | 'automatic') {
  await page.clock.install()
  await page.goto('/?project=app')
  await editor(page).fill('Private reading position\n' + 'Notes for this conversation.\n'.repeat(90))
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('assistant-text').last()).toContainText('Private reading position')
  await editor(page).fill('Unsent reading notes')
  await editor(page).evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 7, 'backward'))
  const port = page.getByTestId('transcript-scroll')
  const top = await port.evaluate(node => {node.scrollTop = 170; return node.scrollTop})
  expect(top).toBeGreaterThan(0)
  await expect(page.getByTestId('jump-to-latest')).toBeVisible()
  await page.clock.pauseAt(Date.now() + test.info().timeout)
  await expect(editor(page)).toBeFocused()
  const writes = submissions(page)
  const release = Promise.withResolvers<void>()
  let checks = 0
  await page.route('**/api/auth/me', async route => {
    if (++checks === 1) {return route.fulfill({ status: 503 })}
    await release.promise
    await route.continue()
  })
  // Loopback-only browsers may report offline. Only the timer case needs an online hint for this failure.
  if (via === 'automatic') {await setOnlineHint(page, true)}
  await page.evaluate(() => {window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus'))})
  const retry = page.getByRole('button', { name: 'Retry', exact: true })
  await expect(retry).toBeFocused()
  await expect(page.getByText('Could not verify your sign-in.')).toBeVisible()
  await expect(page.getByTestId('assistant-message')).toBeVisible()
  await expect(page).toHaveTitle(/Private reading position/)
  await expect(editor(page)).toBeVisible()
  await shot(page, 'failed-503')
  expect(checks).toBe(1)
  const confirmed = page.waitForResponse('**/api/auth/me')
  try {
    if (via === 'keyboard') {await page.keyboard.press('Enter')}
    else {await page.clock.runFor(3000)}
    await expect.poll(() => checks).toBe(2)
    if (via === 'automatic') {
      await expect(page.locator('dialog:modal')).toBeVisible()
      await expect(retry).toBeFocused()
    }
    await expect(editor(page)).toBeVisible()
    await expect(page).toHaveTitle(/Private reading position/)
  } finally {release.resolve()}
  expect((await confirmed).status()).toBe(200)
  await expect(editor(page)).toBeFocused()
  await expect(retry).toBeHidden()
  await shot(page, 'recovered-503')
  await expect(editor(page)).toHaveValue('Unsent reading notes')
  expect(await editor(page).evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd, node.selectionDirection])).toEqual([2, 7, 'backward'])
  expect(await port.evaluate(node => node.scrollTop)).toBe(top)
  const search = page.getByTestId('session-search')
  await search.click()
  await page.clock.runFor(3000)
  await expect(search).toBeFocused()
  expect(checks).toBe(2)
  expect(writes).toEqual([])
}

test('a failed check can be retried from the keyboard without losing the reading position', async ({ page }) => {
  await retryAtReadingPosition(page, 'keyboard')
})

test('automatic retry restores the selection and reading position when closing the focused dialog', async ({ page }) => {
  await retryAtReadingPosition(page, 'automatic')
})

test('a reachable workspace opens, returns and retries by click and keyboard with a persistent offline hint', async ({ page }) => {
  await page.addInitScript(() => {Object.defineProperty(navigator, 'onLine', { value: false })})
  const initial = page.waitForResponse('**/api/auth/me')
  await page.goto('/')
  expect((await initial).status()).toBe(200)
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  await editor(page).fill('Private draft')
  await restorePage(page)
  const retry = page.getByRole('button', { name: 'Retry', exact: true })
  for (const via of ['click', 'keyboard']) {
    expect(await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'))
      return document.body.inert
    })).toBe(false)
    await expect(editor(page)).toBeVisible()
    await expect(retry).toBeFocused()
    const confirmed = page.waitForResponse('**/api/auth/me')
    if (via === 'click') {await retry.click()}
    else {await page.keyboard.press('Enter')}
    expect((await confirmed).status()).toBe(200)
    await expect(editor(page)).toBeFocused()
    await expect(editor(page)).toHaveValue('Private draft')
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  }
})

async function pauseWithDraft(page: Page) {
  await page.clock.install()
  await page.goto('/')
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  await editor(page).fill('Private draft')
  await page.clock.pauseAt(Date.now() + test.info().timeout)
  let checks = 0
  page.on('request', request => {if (request.url().endsWith('/api/auth/me')) {checks++}})
  return { checks: () => checks, retry: page.getByRole('button', { name: 'Retry', exact: true }) }
}

test('an offline hint suppresses an already queued automatic retry even before the offline event', async ({ page }) => {
  const { checks, retry } = await pauseWithDraft(page)
  await setOnlineHint(page, true)
  await page.route('**/api/auth/me', route => route.fulfill({ status: 503 }), { times: 1 })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(retry).toBeFocused()
  await setOnlineHint(page, false)
  await page.clock.runFor(3000)
  await expect(retry).toBeFocused()
  await expect(editor(page)).toBeVisible()
  expect(checks()).toBe(1)
})

test('a disconnected browser attempts one manual check and stays locked without polling', async ({ page, context }) => {
  const { checks, retry } = await pauseWithDraft(page)
  await context.setOffline(true)
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  // A browser already reporting offline need not emit another transition.
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await expect(retry).toBeFocused()
  await page.clock.runFor(3000)
  expect(checks()).toBe(0)
  const failed = page.waitForEvent('requestfailed', request => request.url().endsWith('/api/auth/me'))
  await retry.click()
  expect((await failed).failure()?.errorText).toContain('ERR_INTERNET_DISCONNECTED')
  await expect(retry).toBeFocused()
  await page.clock.runFor(6000)
  await expect(retry).toBeFocused()
  await expect(editor(page)).toBeVisible()
  expect(checks()).toBe(1)
})

for (const interruption of ['offline', 'timeout']) {
  test(`a check interrupted by ${interruption} under an offline hint cannot unlock with a late success`, async ({ page }) => {
    const { checks, retry } = await pauseWithDraft(page)
    await setOnlineHint(page, false)
    const pending = Promise.withResolvers<Route>()
    await page.route('**/api/auth/me', route => pending.resolve(route), { times: 1 })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const check = await pending.promise
    const response = await check.fetch()
    expect(response.status()).toBe(200)
    await expect(editor(page)).toBeVisible()
    const aborted = page.waitForEvent('requestfailed', request => request === check.request())
    if (interruption === 'offline') {await page.evaluate(() => window.dispatchEvent(new Event('offline')))}
    else {await page.clock.runFor(10_000)}
    await expect(retry).toBeFocused()
    await check.fulfill({ response })
    await aborted
    await page.clock.runFor(3000)
    await expect(retry).toBeFocused()
    await expect(editor(page)).toBeVisible()
    await expect(page.locator('body')).toHaveAttribute('data-workspace-paused', '')
    expect(checks()).toBe(1)
  })
}

test('a narrow offline tab offers a localized retry and verifies on reconnect', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => localStorage.setItem('bangent.locale', 'zh'))
  await page.goto('/?project=app')
  await editor(page).fill('私有草稿')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    window.dispatchEvent(new Event('offline'))
  })
  await expect(page.getByRole('button', { name: '重试' })).toBeFocused()
  await expect(editor(page)).toBeVisible()
  await shot(page, 'offline')
  const confirmed = page.waitForResponse('**/api/auth/me')
  await page.evaluate(() => {Reflect.deleteProperty(navigator, 'onLine'); window.dispatchEvent(new Event('online'))})
  expect((await confirmed).status()).toBe(200)
  await expect(editor(page)).toBeFocused()
  await expect(editor(page)).toHaveValue('私有草稿')
})

test('return and refocus with a failed or superseded check: the draft stays visible but cannot be sent until confirmed', async ({ page }) => {
  await draft(page)
  const writes = submissions(page)
  const old = Promise.withResolvers<void>()
  const current = Promise.withResolvers<void>()
  let checks = 0
  await page.route('**/api/auth/me', async (route) => {
    checks++
    if (checks === 1) {
      const response = await route.fetch()
      await old.promise
      await route.fulfill({ response })
    } else if (checks === 2) {await route.fulfill({ status: 503 })}
    else {await current.promise; await route.continue()}
  })
  try {
    const title = await page.title()
    const canceled = page.waitForEvent('requestfailed', request => request.url().endsWith('/api/auth/me'))
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await expect.poll(() => checks).toBe(1)
    await page.keyboard.press('Enter')
    await page.evaluate(() => {window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus'))})
    await expect(page.getByText('Could not verify your sign-in.')).toBeVisible()
    await expect(page).toHaveTitle(title)
    old.resolve()
    await canceled
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await expect(page.locator('aside')).toBeVisible()
    await expect(page.getByTestId('attachment-name')).toBeVisible()
    await page.keyboard.press('Enter')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => checks).toBeGreaterThan(2)
    await expect(editor(page)).toBeVisible()
    await page.keyboard.press('Enter')
  } finally {old.resolve(); current.resolve()}
  await expect(page.locator('body')).not.toHaveAttribute('data-workspace-paused', '')
  await expect(editor(page)).toBeVisible()
  await expect(editor(page)).toHaveValue('Edited before leaving')
  await expect(reference(page)).toBeVisible()
  await expect(page.getByTestId('attachment-name')).toHaveText('original.png')
  expect(writes).toEqual([])
  const uploaded = page.waitForRequest((request) => request.method() === 'PATCH' && request.url().includes('/attachments/uploads/'))
  await page.getByTestId('send-button').click()
  expect((await uploaded).postDataBuffer()?.equals(image)).toBe(true)
  await expect(page.getByTestId('user-image')).toHaveCount(1)
})

test('a queued draft retires a replaced login without a Cookie Store event or another keystroke', async ({ page, context, baseURL }) => {
  const original = await ownerClient(context, baseURL!)
  const { id } = await original.sessions.create({ project: 'app' })
  await original.sessions.saveDraft(id, 'Saved before switching')
  await page.addInitScript(() => {Object.defineProperty(window, 'cookieStore', { value: undefined })})
  await page.clock.install()
  await page.goto(`/s/${id}`)
  await expect(editor(page)).toHaveValue('Saved before switching')
  await page.clock.pauseAt(Date.now() + test.info().timeout)
  let writes = 0
  page.on('request', request => {if (request.url().endsWith(`/sessions/${id}/draft`)) {writes++}})
  await editor(page).fill('Queued in the old tab')
  await login(context, baseURL!)
  await page.clock.runFor(1000)
  await expect(page.getByRole('button', { name: 'Sign in again' })).toBeVisible()
  await expect(editor(page)).toHaveCount(0)
  expect(writes).toBe(0)
  const current = await ownerClient(context, baseURL!)
  expect((await current.sessions.get(id)).draft).toBe('Saved before switching')
})

test('another login with the same email discards the entire workspace, even an open palette and its draft', async ({ page, context, baseURL }) => {
  let title = 'Earlier private work'
  let streams = 0
  await page.route((url) => url.pathname === '/api/sessions', async (route) => {
    if (route.request().headers().accept?.includes('text/event-stream')) {
      streams++
      return route.continue()
    }
    const session = { id: 'example', title, project: 'app', hasMessages: true, running: false, updatedAt: 1000 }
    return route.fulfill({ json: { sessions: [session], nextCursor: null, counts: { app: 1 }, archivedCount: 0 } })
  })
  await draft(page)
  await expect(page.locator('aside')).toContainText(title)
  await page.keyboard.press('Control+k')
  await page.getByTestId('command-input').fill('private search')
  const writes = submissions(page)
  const release = Promise.withResolvers<void>()
  await page.route('**/api/auth/me', async (route) => {await release.promise; await route.continue()})
  try {
    title = 'Freshly loaded work'
    const pending = page.waitForRequest('**/api/auth/me')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await pending
    await expect(page.getByTestId('command-input')).toBeFocused()
    await expect(page.getByTestId('command-input')).toHaveValue('private search')
    await expect(page.getByTestId('chat-page')).toBeVisible()
    const retired = await watchRetirement(page)
    await shot(page, 'before-replacement')
    await login(context, baseURL!)
    await retired()
    await expect(page.getByTestId('command-palette')).toBeHidden()
    await expect(page.getByTestId('chat-page')).toBeHidden()
    await expect(page.getByRole('button', { name: 'Sign in again' })).toBeVisible()
    await shot(page, 'after-replacement')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
  } finally {release.resolve()}
  expect(writes).toEqual([])
  await signInAgain(page)
  await expect(editor(page)).toBeVisible()
  await expect(editor(page)).toHaveValue('')
  await expect(page.getByTestId('attachment-name')).toHaveCount(0)
  await expect(reference(page)).toHaveCount(0)
  await expect(page.getByTestId('command-palette')).toHaveCount(0)
  await expect(page.locator('aside')).toContainText(title)
  await expect(page.getByText('Earlier private work')).toHaveCount(0)
  expect(streams).toBeGreaterThanOrEqual(2)
  expect(writes).toEqual([])
})

test('an expired session conceals the title, transcript and portal before leaving the owner view', async ({ page }) => {
  await page.goto('/?project=app')
  await editor(page).fill('Private transcript')
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('assistant-message')).toContainText('Private transcript')
  await expect(page).toHaveTitle(/Private transcript/)
  await page.keyboard.press('Control+k')
  await expect(page.getByTestId('command-palette')).toBeVisible()
  const release = Promise.withResolvers<void>()
  const retired = await watchRetirement(page)
  const pending = page.waitForRequest('**/api/auth/me')
  const login = page.waitForRequest(request => request.isNavigationRequest() && new URL(request.url()).pathname === '/login')
  await page.route('**/api/auth/me', async (route) => {await release.promise; await route.fulfill({ status: 401 })})
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await pending
    await expect(page).toHaveTitle(/Private transcript/)
    await expect(page.getByTestId('command-palette')).toBeVisible()
    await expect(page.getByTestId('assistant-message')).toBeVisible()
    await shot(page, 'awaiting-401')
  } finally {release.resolve()}
  await retired()
  await login
  await expect(page.getByTestId('command-palette')).toBeHidden()
  await expect(page.getByTestId('assistant-message')).toBeHidden()
  await expect(page.getByTestId('chat-page')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible()
  await shot(page, 'retired-401')
})

for (const pause of ['create', 'upload'] as const) {
  test(`a late ${pause} response cannot advance the old submission after a fresh confirmation`, async ({ page }) => {
    await draft(page)
    const writes = submissions(page)
    const waiting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const create = pause === 'create'
    await page.route(create ? '**/api/sessions' : '**/attachments/uploads', async (route) => {
      if (route.request().method() !== 'POST') {return route.continue()}
      const response = await route.fetch()
      waiting.resolve()
      await release.promise
      await route.fulfill({ response })
    })
    try {
      await page.getByTestId('send-button').click()
      await waiting.promise
      const confirmed = page.waitForResponse('**/api/auth/me')
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      expect((await confirmed).status()).toBe(200)
      await expect(page.locator('body')).not.toHaveAttribute('data-workspace-paused', '')
      await expect(page.getByTestId('chat-page')).toBeVisible()
    } finally {release.resolve()}
    if (create) {
      await expect(editor(page)).toBeEnabled()
      await expect(editor(page)).toHaveValue('Edited before leaving')
    } else {
      await expect(page.getByTestId('pending-message').getByRole('button', { name: 'Retry' })).toBeVisible()
    }
    expect(writes).toHaveLength(create ? 1 : 2)
  })
}
