import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { e2eOwner } from './owner'

test.use({ storageState: { cookies: [], origins: [] } })

async function submitEarly(page: Page, path = '/login') {
  const scripts = Promise.withResolvers<void>()
  await page.route('**/*.js', async route => {
    await scripts.promise
    await route.continue()
  })
  let logins = 0
  page.on('request', request => {
    if (request.url().endsWith('/api/auth/login')) {logins++}
  })
  const submit = page.getByTestId('login-submit')
  try {
    await page.goto(path, { waitUntil: 'commit' })
    await page.getByTestId('login-email').fill(e2eOwner.email)
    await page.getByTestId('login-password').fill(e2eOwner.password)
    await expect(submit).toBeDisabled()
  } finally {scripts.resolve()}
  await expect(submit).toBeEnabled()
  expect(logins).toBe(0)
  const login = page.waitForResponse('**/api/auth/login')
  await submit.click()
  return { response: await login, submissions: () => logins }
}

test('sign in once with both fields filled before the page scripts run', async ({ page }) => {
  const { response, submissions } = await submitEarly(page)
  expect(response.status()).toBe(200)
  await expect(page).toHaveURL('/')
  await expect(page.getByTestId('composer-input')).toBeVisible()
  expect(submissions()).toBe(1)
})

test('a conflict retires an early-filled form until the user signs in again to a blank chat', async ({ page }) => {
  await page.route('**/api/auth/login', route => route.fulfill({
    status: 409,
    headers: { 'cache-control': 'no-store', 'x-bangent-login-conflict': '1' },
    json: { error: { code: 'login-changed', message: 'Login changed or client out of date. Update or reload the app and sign in again.' } },
  }), { times: 1 })
  const { response, submissions } = await submitEarly(page, '/login?next=%2Fsettings')
  expect(response.status()).toBe(409)
  await expect(page.getByRole('heading', { name: 'Your sign-in has changed.', exact: true })).toBeVisible()
  await expect(page.getByTestId('login')).toHaveCount(0)
  await expect(page.getByTestId('settings-page')).toHaveCount(0)
  await expect(page.getByTestId('chat-page')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Sign in again' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/login?reauth=1')
  await expect(page.getByTestId('login-submit')).toBeEnabled()
  await expect(page.getByTestId('login-email')).toHaveValue('')
  await expect(page.getByTestId('login-password')).toHaveValue('')
  expect(submissions()).toBe(1)

  await page.getByTestId('login-email').fill(e2eOwner.email)
  await page.getByTestId('login-password').fill(e2eOwner.password)
  const login = page.waitForResponse('**/api/auth/login')
  const verified = page.waitForResponse('**/api/auth/me')
  await page.getByTestId('login-password').press('Enter')
  expect((await login).status()).toBe(200)
  expect((await verified).status()).toBe(200)
  await expect(page).toHaveURL('/')
  await expect(page.getByTestId('empty-state')).toBeVisible()
  await expect(page.locator('aside [aria-current="page"]')).toHaveCount(0)
  const editor = page.getByTestId('composer-input')
  await expect(editor).toHaveValue('')
  await editor.click()
  await page.keyboard.type('New note')
  await expect(editor).toHaveValue('New note')
  expect(submissions()).toBe(2)

  // A canned conflict must not hide a stale submission. Only report the comparison, never the fields.
  const sent = response.request().postDataJSON()
  expect(sent.email === e2eOwner.email && sent.password === e2eOwner.password).toBe(true)
})
