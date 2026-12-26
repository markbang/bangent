import { loginOwner, ownerClient, ownerHeaders, signInAgain } from './owner-client'
import { expect, test } from '@playwright/test'
import type { BrowserContext, Page } from '@playwright/test'
import { e2eOwner } from './owner'
import { watchReadingEntry } from './reading-entry-probe'

test.use({ storageState: { cookies: [], origins: [] } })

async function login(context: BrowserContext, origin: string) {
  await loginOwner(context, origin)
  return (await ownerClient(context, origin)).sessions
}

async function logout(context: BrowserContext, origin: string) {
  const headers = await ownerHeaders(context, origin)
  const response = await context.request.post('/api/auth/logout', { headers })
  expect(response.ok()).toBe(true)
}

async function neutral(page: Page) {
  await expect(page).toHaveURL('/')
  await expect(page.getByTestId('empty-state')).toBeVisible()
  await expect(page.locator('aside [aria-current="page"]')).toHaveCount(0)
}

for (const guest of [false, true]) {
  test(`a missing private link stays neutral ${guest ? 'after sign-in' : 'when signed in'} until a chat is chosen`, async ({ page, context, baseURL }) => {
    const sessions = await login(context, baseURL!)
    const { id } = await sessions.create({ project: 'app' })
    const title = `Unread itinerary ${id.slice(-8)}`
    await sessions.prompt(id, { text: title })
    await expect.poll(async () => (await sessions.get(id)).view.resultId).toBeTruthy()
    await sessions.rename(id, title)
    if (guest) {await logout(context, baseURL!)}
    else {
      // An extension inspecting entry keys in an isolated world can leave Chromium's main-world history read stale.
      const browser = await context.newCDPSession(page)
      await browser.send('Page.enable')
      await browser.send('Page.addScriptToEvaluateOnNewDocument', {
        worldName: 'history-observer',
        source: `let pushed = false
          navigation.addEventListener('currententrychange', function inspect(event) {
            Object.keys(history.state ?? {})
            if (pushed) navigation.removeEventListener('currententrychange', inspect)
            pushed = event.navigationType === 'push'
          })`,
      })
    }

    const missing = crypto.randomUUID()
    const denied = page.waitForResponse(response => new URL(response.url()).pathname === `/api/sessions/${missing}`)
    const requests: Array<string> = []
    page.on('request', request => {
      const { pathname } = new URL(request.url())
      if (pathname.startsWith(`/api/sessions/${id}`)) {requests.push(pathname)}
    })
    await page.goto(`/s/${missing}`)
    if (guest) {
      await page.getByRole('link', { name: 'Sign in' }).click()
      await page.getByTestId('login-email').fill(e2eOwner.email)
      await page.getByTestId('login-password').fill(e2eOwner.password)
      await page.getByTestId('login-submit').click()
    }
    expect((await denied).status()).toBe(404)
    await neutral(page)
    await expect(page.getByTestId('composer-input')).toBeEditable()
    const row = page.locator('aside').getByTestId('session-row').filter({ hasText: title })
    await expect(row).toContainText('New reply')
    expect(requests).toEqual([])

    let visits = 0
    page.on('framenavigated', frame => {if (frame === page.mainFrame()) {visits++}})
    const read = page.waitForResponse(`**/sessions/${id}/result/ack`)
    if (guest) {await row.press('Enter')} else {await row.click()}
    await expect(page).toHaveURL(`/s/${id}`)
    await expect(page.getByTestId('assistant-text').last()).toContainText(title)
    expect((await read).status()).toBe(204)
    expect(visits).toBeLessThanOrEqual(2) // One navigation and at most one visit mark.
  })
}

test('deletion from another login leaves an empty editor and stops a pending send before opening any other chat', async ({ browser, context, page, baseURL }) => {
  const sessions = await login(context, baseURL!)
  const other = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  const release = Promise.withResolvers<void>()
  try {
    const remote = await login(other, baseURL!)
    const { id } = await sessions.create({ project: 'app' })
    await sessions.prompt(id, { text: 'Trip notes' })
    await expect.poll(async () => (await sessions.get(id)).view.resultId).toBeTruthy()
    const next = await sessions.create({ project: 'app' })
    const title = `Next trip ${next.id.slice(-8)}`
    await sessions.prompt(next.id, { text: title })
    await expect.poll(async () => (await sessions.get(next.id)).view.resultId).toBeTruthy()
    await sessions.rename(next.id, title)

    const writes: Array<string> = []
    page.on('request', request => {
      const { pathname } = new URL(request.url())
      if (request.method() === 'POST' && (pathname === '/api/sessions' || pathname.endsWith('/prompt'))) {writes.push('send')}
      if (pathname.startsWith(`/api/sessions/${next.id}`)) {writes.push('visit')}
    })
    await page.goto(`/s/${id}`)
    await expect(page.getByTestId('assistant-text').last()).toContainText('Trip notes')
    const uploaded = Promise.withResolvers<boolean>()
    const chunk = `**/sessions/${id}/attachments/uploads/*`
    await page.route(chunk, async route => {
      const response = await route.fetch()
      uploaded.resolve(response.ok())
      await release.promise
      await route.fulfill({ response })
    }, { times: 1 })
    const input = page.getByTestId('composer-input')
    const file = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') }
    await page.getByTestId('attach-input').setInputFiles(file)
    await input.fill('Send with notes')
    await page.getByTestId('send-button').click()
    expect(await uploaded.promise).toBe(true)
    await input.fill('Unsent draft')
    await page.getByTestId('attach-input').setInputFiles(file)
    const missing = page.waitForResponse(response => response.status() === 404 && new URL(response.url()).pathname === `/api/sessions/${id}`)
    await remote.delete(id)
    await missing
    await neutral(page)
    await expect(page.getByTestId('session-deleted')).toHaveText('The session you opened no longer exists.')
    await expect(input).toBeEditable()
    await expect(input).toHaveValue('')
    await expect(page.getByTestId('attachment-chip')).toHaveCount(0)
    await expect(page.getByTestId('assistant-text')).toHaveCount(0)
    const late = page.waitForResponse(chunk)
    release.resolve()
    await late
    const row = page.locator('aside').getByTestId('session-row').filter({ hasText: title })
    await expect(row).toContainText('New reply')
    expect(writes).toEqual([])
    const read = page.waitForResponse(`**/sessions/${next.id}/result/ack`)
    await row.click()
    expect((await read).status()).toBe(204)
    await expect(input).toHaveValue('')
    expect(writes).not.toContain('send')
  } finally {
    release.resolve()
    await other.close()
  }
})

for (const direction of ['back', 'forward'] as const) {
  test(`a new login cannot open or read a previous private entry on ${direction}`, async ({ page, context, baseURL }) => {
    const sessions = await login(context, baseURL!)
    const { id } = await sessions.create({ project: 'app' })
    const title = `Pier schedule ${id.slice(-8)}`
    await sessions.prompt(id, { text: title })
    await expect.poll(async () => (await sessions.get(id)).view.resultId).toBeTruthy()
    await sessions.rename(id, title)
    const path = `/s/${id}`
    const row = page.locator('aside').getByTestId('session-row').filter({ hasText: title })
    const read = page.waitForResponse(`**/sessions/${id}/result/ack`)
    if (direction === 'back') {
      await page.goto('/?project=app')
      await row.click()
    } else {
      await page.goto('/favicon.svg')
      await page.goto(path)
    }
    expect((await read).status()).toBe(204)
    await expect(page).toHaveURL(path)
    if (direction === 'back') {await page.goto('/favicon.svg')}
    else {
      await page.reload()
      await expect(page.getByTestId('assistant-text').last()).toContainText(title)
      await page.goBack()
    }
    await expect(page).toHaveURL('/favicon.svg')
    await logout(context, baseURL!)
    let active = await login(context, baseURL!)
    await active.prompt(id, { text: 'A later departure' })
    const unread = async () => (await active.list()).sessions.find(item => item.id === id)?.result?.id
    await expect.poll(unread).toBeTruthy()
    const result = await unread()
    const requests: Array<string> = []
    page.on('request', request => {
      const { pathname } = new URL(request.url())
      if (pathname.startsWith(`/api/sessions/${id}`)) {requests.push(pathname)}
    })
    if (direction === 'back') {await page.goBack()} else {await page.goForward()}
    await expect(page.getByRole('button', { name: 'Sign in again' })).toBeVisible()
    expect(requests).toEqual([])
    expect(await unread()).toBe(result)
    await signInAgain(page)
    active = (await ownerClient(context, baseURL!)).sessions
    await neutral(page)
    await page.reload()
    await neutral(page)
    await expect(row).toContainText('New reply')
    expect(requests).toEqual([])
    expect(await unread()).toBe(result)
    const receipt = page.waitForResponse(`**/sessions/${id}/result/ack`)
    await row.click()
    await expect(page.getByTestId('assistant-text').last()).toContainText('A later departure')
    expect((await receipt).status()).toBe(204)
    await expect.poll(unread).toBeUndefined()
  })
}

test('replacing an open login drops the project scope, not a new explicit project link', async ({ page, context, baseURL }) => {
  await login(context, baseURL!)
  await page.goto('/?project=trusty')
  await expect(page.getByTestId('project-picker')).toHaveText('trusty')
  await login(context, baseURL!)
  await signInAgain(page)
  await neutral(page)
  await page.goto('/?project=trusty')
  await expect(page.getByTestId('project-picker')).toHaveText('trusty')
})

const project = '/?project=trusty'

for (const visit of ['back', 'back with normal cache', 'new link'] as const) {
  test(`a signed-out project visit chooses the login destination before the first login request: ${visit}`, async ({ page, context, baseURL }) => {
    const browser = await context.newCDPSession(page)
    const returning = visit !== 'new link'
    if (returning) {
      await login(context, baseURL!)
      await page.goto(project)
      await expect(page.getByTestId('project-picker')).toHaveText('trusty')
      await page.goto('/favicon.svg')
      await logout(context, baseURL!)
      // Force a real document request, not a cached copy of the signed-in shell.
      if (visit === 'back') {await browser.send('Network.clearBrowserCache')}
    }
    const logins: Array<string> = []
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === '/login') {logins.push(url.pathname + url.search)}
    })
    const response = returning ? await page.goBack({ waitUntil: 'commit' }) : await page.goto(project, { waitUntil: 'commit' })
    await expect(page.getByTestId('login')).toBeVisible()
    const expected = returning ? '/login' : `/login?next=${encodeURIComponent(project)}`
    expect(logins).toEqual([expected])
    if (visit !== 'back with normal cache') {
      expect(response?.url()).toBe(baseURL + project)
      expect(response?.headers()['cache-control']).toBe('private, no-cache')
    }
    await expect(page).toHaveURL(expected)
    const history = await browser.send('Page.getNavigationHistory')
    expect(history.entries[history.currentIndex].url).toBe(baseURL + expected)
    await page.getByTestId('login-email').fill(e2eOwner.email)
    await page.getByTestId('login-password').fill(e2eOwner.password)
    await page.getByTestId('login-submit').click()
    if (returning) {
      await neutral(page)
      await expect(page.locator('aside').getByTestId('scope-trigger')).toHaveText('All projects')
    } else {
      await expect(page).toHaveURL(project)
      await expect(page.getByTestId('project-picker')).toHaveText('trusty')
    }
  })
}

for (const button of ['left', 'middle'] as const) {
  test(`a signed-out project link opened in a new tab keeps its scope through login: ${button} click`, async ({ page, context, baseURL }) => {
    const target = button === 'left' ? ' target="_blank"' : ''
    await page.setContent(`<a href="${baseURL}${project}"${target}>trusty</a>`)
    const opened = context.waitForEvent('page')
    await page.getByRole('link').click({ button })
    const tab = await opened
    await expect(tab).toHaveURL(`/login?next=${encodeURIComponent(project)}`)
    await tab.getByTestId('login-email').fill(e2eOwner.email)
    await tab.getByTestId('login-password').fill(e2eOwner.password)
    await tab.getByTestId('login-submit').click()
    await expect(tab).toHaveURL(project)
    await expect(tab.locator('aside').getByTestId('scope-trigger')).toHaveText('trusty')
  })
}

test.describe('project links without scripts', () => {
  test.use({ javaScriptEnabled: false })
  test('the page itself offers a neutral keyboard path to sign in', async ({ page }) => {
    // Playwright's page request events omit the browser's own favicon requests.
    const browser = await page.context().newCDPSession(page)
    const requests: Array<string> = []
    browser.on('Network.requestWillBeSent', ({ request }) => {
      const url = new URL(request.url)
      if (url.pathname.startsWith('/api/') || url.pathname === '/login') {requests.push(`${request.method} ${url.pathname}${url.search}`)}
    })
    await browser.send('Network.enable')
    const response = await page.goto(`${project}&note=UntrustedMarker`)
    expect(await response?.text()).not.toMatch(/trusty|UntrustedMarker|prefetch/i)
    const link = page.getByRole('link', { name: 'Sign in' })
    await expect(link).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(link).toBeFocused()
    expect(requests).toEqual([])
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL('/login')
    await expect(page.getByTestId('login')).toBeVisible()
    expect(requests).toEqual(['GET /login'])
  })
})

test('signing out abandons a private target without turning it into a guest deep link', async ({ page, context, baseURL }) => {
  const sessions = await login(context, baseURL!)
  const { id } = await sessions.create({ project: 'app' })
  await page.goto(`/s/${id}`)
  await expect(page.getByTestId('composer-input')).toBeEnabled()
  await page.goto('/favicon.svg')
  await logout(context, baseURL!)
  await page.goBack()
  await expect(page).toHaveURL('/login')
  await page.getByTestId('login-email').fill(e2eOwner.email)
  await page.getByTestId('login-password').fill(e2eOwner.password)
  await page.getByTestId('login-submit').click()
  await neutral(page)
  await page.goto(`/s/${id}`)
  await expect(page.getByTestId('composer-input')).toBeEnabled()
  await expect(page).toHaveURL(`/s/${id}`)
})

test('signing back in on the same tab after cookie loss leaves a marked shared chat closed', async ({ page, context, baseURL }) => {
  const sessions = await login(context, baseURL!)
  const { id } = await sessions.create({ project: 'app' })
  const title = `Shared itinerary ${id.slice(-8)}`
  const message = `QuietAlpha departure ${id.slice(-8)}`
  await sessions.rename(id, title)
  expect((await sessions.setShared(id, true)).shared).toBe(true)
  await sessions.prompt(id, { text: message })
  const read = page.waitForResponse(`**/sessions/${id}/result/ack`)
  await page.goto(`/s/${id}`)
  await expect(page).toHaveURL(`/s/${id}`)
  await expect(page.locator('aside [aria-current="page"]')).toContainText(title)
  await expect(page.getByTestId('assistant-text').last()).toContainText(message)
  expect((await read).status()).toBe(204)

  const entry = await watchReadingEntry(page, title, true)
  expect(entry.marked).toBe(true)
  await context.clearCookies()
  await page.keyboard.press('Tab')
  await expect(page).toHaveURL('/login')
  await expect(page.getByTestId('login-submit')).toBeEnabled()
  await page.getByTestId('login-email').fill(e2eOwner.email)
  await page.getByTestId('login-password').fill(e2eOwner.password)

  // The login POST and the signed-in session list belong outside the loss window.
  const { events, dropped } = await entry.report()
  expect(dropped).toBe(0)
  expect(events.filter(event => event.kind === 'commit').map(event => event.target)).toEqual(['login'])
  const kinds = events.map(event => event.kind)
  expect(kinds).toContain('unmarked')
  expect(kinds).toContain('bangent:login-ended')
  expect(kinds.filter(kind => ['guest-read', 'api-write', 'setItem', 'clear', 'private-content', 'sample-error', 'unavailable', 'detach', 'failed'].includes(kind))).toEqual([])
  const samples = events.slice(kinds.indexOf('bangent:login-ended') + 1).filter(event => event.kind === 'sample')
  expect(samples.length).toBeGreaterThan(0)
  expect(samples.every(sample => sample.inert && sample.hidden && sample.neutralTitle)).toBe(true)

  const submitted = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/auth/login')
  await page.getByTestId('login-submit').click()
  expect((await submitted).ok()).toBe(true)
  await neutral(page)
  const signedIn = await ownerClient(context, baseURL!)
  await expect(page.locator('aside').getByTestId('session-row').filter({ hasText: title })).toBeVisible()
  await expect(page.getByTestId('composer-input')).toBeEditable()
  await expect(page.getByTestId('composer-input')).toHaveValue('')
  await expect(page.locator('main')).not.toContainText(message)
  const browser = await context.newCDPSession(page)
  const history = await browser.send('Page.getNavigationHistory')
  expect(history.entries[history.currentIndex].url).toBe(`${baseURL}/`)
  expect(history.entries.some(item => item.url.includes(id))).toBe(false)
  expect(await page.evaluate(() => 'privateVisit' in (window.history.state ?? {}))).toBe(false)
  await signedIn.sessions.delete(id)
})
