import { expect, test } from '@playwright/test'
import { e2eOwner } from './owner'

test.use({ storageState: { cookies: [], origins: [] } })

test('sign in once with both fields filled before the page scripts run', async ({ page }) => {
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
    await page.goto('/login', { waitUntil: 'commit' })
    await page.getByTestId('login-email').fill(e2eOwner.email)
    await page.getByTestId('login-password').fill(e2eOwner.password)
    await expect(submit).toBeDisabled()
  } finally {scripts.resolve()}
  await expect(submit).toBeEnabled()
  expect(logins).toBe(0)
  const login = page.waitForResponse('**/api/auth/login')
  await submit.click()
  expect((await login).status()).toBe(200)
  await expect(page).toHaveURL('/')
  await expect(page.getByTestId('composer-input')).toBeVisible()
  expect(logins).toBe(1)
})
