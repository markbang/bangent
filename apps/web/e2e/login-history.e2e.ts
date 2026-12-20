import { createClient, csrfCookie, csrfHeader } from '@bangent/sdk'
import { expect, test } from '@playwright/test'
import type { BrowserContext, Page } from '@playwright/test'
import { e2eOwner } from './owner'

test.use({ storageState: { cookies: [], origins: [] } })

async function login(context: BrowserContext, origin: string) {
  const response = await context.request.post('/api/auth/login', { headers: { origin }, data: e2eOwner })
  expect(response.ok()).toBe(true)
  const cookies = await context.cookies(origin)
  const csrf = cookies.find(cookie => cookie.name === csrfCookie)!.value
  return createClient({ baseUrl: origin, fetch: (url, init) => {
    const headers = new Headers(init.headers)
    headers.set('origin', origin)
    headers.set(csrfHeader, csrf)
    headers.set('cookie', cookies.map(({ name, value }) => `${name}=${value}`).join('; '))
    return fetch(url, { ...init, headers })
  } }).sessions
}

async function logout(context: BrowserContext, origin: string) {
  const csrf = (await context.cookies(origin)).find(cookie => cookie.name === csrfCookie)!.value
  const response = await context.request.post('/api/auth/logout', { headers: { origin, [csrfHeader]: csrf } })
  expect(response.ok()).toBe(true)
}

async function neutral(page: Page) {
  await expect(page).toHaveURL('/')
  await expect(page.getByTestId('empty-state')).toBeVisible()
  await expect(page.locator('aside [aria-current="page"]')).toHaveCount(0)
}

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
    const active = await login(context, baseURL!)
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
  await neutral(page)
  await page.goto('/?project=trusty')
  await expect(page.getByTestId('project-picker')).toHaveText('trusty')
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
