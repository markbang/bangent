import { loginOwner, ownerHeaders } from './owner-client'
import { expect, test } from '@playwright/test'
import { e2eOwner } from './owner'

test.use({ storageState: { cookies: [], origins: [] } })
const revoke = '**/api/auth/logout/revoke'

test.beforeEach(async ({ page, context, baseURL }) => {
  await loginOwner(context, baseURL!)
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
  await loginOwner(context, baseURL!)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Your sign-in has changed.', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in again' })).toBeFocused()
  await expect(page.getByTestId('settings-page')).toHaveCount(0)
  expect(writes).toBe(1)
  expect((await context.request.get('/api/auth/me')).status()).toBe(200)
})

test('a revoked login retires the prepared form without replaying it as a guest', async ({ page, context, baseURL }) => {
  let submissions = 0
  page.on('request', request => {if (request.url().endsWith('/api/auth/login')) {submissions++}})
  await page.goto('/login?reauth=1&next=%2Fsettings')
  await expect(page.getByTestId('login-submit')).toBeEnabled()
  await page.getByTestId('login-email').fill(e2eOwner.email)
  await page.getByTestId('login-password').fill(e2eOwner.password)
  const headers = await ownerHeaders(context, baseURL!)
  expect((await context.request.post('/api/auth/logout/revoke', { headers })).ok()).toBe(true)
  await page.getByTestId('login-password').press('Enter')
  await expect(page.getByRole('heading', { name: 'Your previous sign-in has expired.', exact: true })).toBeVisible()
  await expect(page.getByTestId('login')).toHaveCount(0)
  const again = page.getByRole('button', { name: 'Sign in again' })
  await expect(again).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/login?reauth=1')
  await expect(page.getByTestId('login-submit')).toBeEnabled()
  await expect(page.getByTestId('login-password')).toHaveValue('')
  expect(submissions).toBe(1)
  await page.getByTestId('login-email').fill(e2eOwner.email)
  await page.getByTestId('login-password').fill(e2eOwner.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL('/')
  expect(submissions).toBe(2)
})

test('an unavailable login check offers a fresh check without claiming the login changed', async ({ page, context, baseURL }) => {
  const headers = await ownerHeaders(context, baseURL!)
  expect((await context.request.post('/api/auth/logout/revoke', { headers })).ok()).toBe(true)
  await page.route('**/api/auth/me', route => route.fulfill({ status: 503 }), { times: 1 })
  await page.goto('/login?next=%2Fsettings')
  await expect(page.getByRole('heading', { name: 'Could not verify your sign-in.', exact: true })).toBeVisible()
  await expect(page.getByTestId('login')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Sign in again' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/login?reauth=1')
  await expect(page.getByTestId('login-submit')).toBeEnabled()
  expect((await context.request.get('/api/auth/me')).status()).toBe(401)
})

test('a confirmed sign-out leaves new guest links and new sign-in targets usable in the same tab', async ({ page, context, baseURL }) => {
  const headers = await ownerHeaders(context, baseURL!)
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
