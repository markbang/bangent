import { csrfCookie, csrfHeader } from '@bangent/sdk'
import { expect, test } from '@playwright/test'
import { e2eOwner } from './owner'

test.use({ storageState: { cookies: [], origins: [] } })
const revoke = '**/api/auth/logout/revoke'

test.beforeEach(async ({ page, context, baseURL }) => {
  const login = await context.request.post('/api/auth/login', { headers: { origin: baseURL! }, data: e2eOwner })
  expect(login.ok()).toBe(true)
  await page.goto('/')
  await page.getByTestId('open-settings').click()
})

test('an unconfirmed sign-out survives reload and back and only retries on request', async ({ page }) => {
  let writes = 0
  await page.route(revoke, async route => {
    writes++
    if (writes === 1) {return route.abort('connectionreset')}
    if (writes === 2) {return route.fulfill({ status: 403 })}
    if (writes === 3) {return route.fulfill({ status: 503 })}
    return route.continue()
  })
  await page.getByTestId('sign-out').click()
  const retry = page.getByRole('button', { name: 'Retry sign-out' })
  await expect(retry).toBeFocused()
  await page.reload()
  await expect(retry).toBeVisible()
  await page.goBack()
  await expect(retry).toBeVisible()
  await expect(page.getByTestId('chat-page')).toHaveCount(0)
  await expect(page.getByTestId('settings-page')).toHaveCount(0)
  expect(writes).toBe(1)
  for (const count of [2, 3]) {
    await retry.press('Enter')
    await expect.poll(() => writes).toBe(count)
    await expect(retry).toBeFocused()
    expect((await page.request.get('/api/auth/me')).status()).toBe(200)
  }
  await retry.click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByTestId('login-email')).toBeEditable()
  expect((await page.request.get('/api/auth/me')).status()).toBe(401)
  expect(writes).toBe(4)
})

test('a failed sign-out cannot adopt a new login in this browser after reload', async ({ page, context, baseURL }) => {
  let writes = 0
  await page.route(revoke, route => {writes++; return route.abort('connectionreset')})
  await page.getByTestId('sign-out').click()
  await expect(page.getByRole('button', { name: 'Retry sign-out' })).toBeFocused()
  const fresh = await context.request.post('/api/auth/login', { headers: { origin: baseURL! }, data: e2eOwner })
  expect(fresh.ok()).toBe(true)
  await page.reload()
  await expect(page.getByText('Your sign-in has changed. Close this tab.')).toBeVisible()
  await expect(page.getByTestId('settings-page')).toHaveCount(0)
  expect(writes).toBe(1)
  expect((await context.request.get('/api/auth/me')).status()).toBe(200)
})

test('a confirmed sign-out leaves new guest links and new sign-in targets usable in the same tab', async ({ page, context, baseURL }) => {
  const csrf = (await context.cookies()).find(cookie => cookie.name === csrfCookie)!.value
  const headers = { origin: baseURL!, [csrfHeader]: csrf }
  const created = await context.request.post('/api/sessions', { headers, data: { project: 'app' } })
  const { session }: { session: { id: string } } = await created.json()
  const path = `/api/sessions/${session.id}`
  expect((await context.request.patch(path, { headers, data: { title: 'Shared reading' } })).ok()).toBe(true)
  expect((await context.request.patch(path, { headers, data: { shared: true } })).ok()).toBe(true)

  await page.getByTestId('sign-out').click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByTestId('login-email')).toBeEditable()
  expect((await context.request.get('/api/auth/me')).status()).toBe(401)
  expect((await context.request.get(`/api/shared/sessions/${session.id}`)).status()).toBe(200)
  await page.goto(`/s/${session.id}`)
  await expect(page.getByRole('heading', { name: 'Shared reading' })).toBeVisible()
  await expect(page.getByTestId('composer-input')).toHaveCount(0)

  await page.goto('/settings')
  await expect(page).toHaveURL(/\/login\?next=%2Fsettings$/)
  await page.getByTestId('login-email').fill(e2eOwner.email)
  await page.getByTestId('login-password').fill(e2eOwner.password)
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('settings-page')).toBeVisible()
})
