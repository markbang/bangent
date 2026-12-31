import { expect, test } from '@playwright/test'
import { e2eOwner } from './owner'
import { loginOwner, ownerClient, watchRetirement } from './owner-client'

test.use({ storageState: { cookies: [], origins: [] } })

test('a new shared link is read-only immediately after confirmed sign-out, before login starts', async ({ page, context, baseURL }) => {
  await loginOwner(context, baseURL!)
  const { sessions } = await ownerClient(context, baseURL!)
  const shared = await sessions.create({ project: 'app' })
  const privateChat = await sessions.create({ project: 'app' })
  await sessions.rename(privateChat.id, 'Private itinerary')
  const old = await context.newPage()
  const path = `/s/${shared.id}`
  await old.goto(path)
  await old.getByTestId('composer-input').fill('Boarding at gate five')
  await old.getByTestId('send-button').click()
  await expect(old.getByTestId('assistant-text').last()).toHaveText('ack: Boarding at gate five')
  await sessions.rename(shared.id, 'Departure board')
  expect((await sessions.setShared(shared.id, true)).shared).toBe(true)

  await old.screenshot({ path: test.info().outputPath('before-signout.png') })
  const retired = await watchRetirement(old)
  await page.goto('/settings')
  let submissions = 0
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/auth/login') {submissions++}
  })
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route('**/assets/login-*.js', async route => {
    held.resolve()
    await release.promise
    await route.continue()
  }, { times: 1 })
  try {
    const revoked = page.waitForResponse('**/api/auth/logout/revoke')
    await page.getByTestId('sign-out').click()
    expect((await revoked).status()).toBe(200)
    await retired()
    await page.waitForURL('/login', { waitUntil: 'commit' })
    await held.promise
    await expect(page.getByTestId('login-email')).toBeEditable()
    await expect(page.getByTestId('login-submit')).toBeDisabled()
    await page.goto(path, { waitUntil: 'commit' })
  } finally {release.resolve()}

  const workspace = page.getByTestId(/^(workspace-frame|chat-page|composer-input|settings-page)$/)
  await expect(page.getByRole('heading', { name: 'Departure board', exact: true })).toBeVisible()
  await expect(page.getByText('ack: Boarding at gate five', { exact: true })).toBeVisible()
  await expect(workspace).toHaveCount(0)
  await expect(old.getByTestId('chat-page')).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('after-signout-guest.png') })
  await page.goto(`/s/${privateChat.id}`)
  await expect(page.getByRole('heading', { name: 'Session not shared' })).toBeVisible()
  await expect(page.getByText('Private itinerary')).toHaveCount(0)
  await expect(workspace).toHaveCount(0)

  await page.goto('/settings')
  await expect(page).toHaveURL('/login?next=%2Fsettings')
  await expect(page.getByTestId('login-submit')).toBeEnabled()
  await page.getByTestId('login-email').fill(e2eOwner.email)
  await page.getByTestId('login-password').fill(e2eOwner.password)
  expect(submissions).toBe(0)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL('/settings')
  await expect(page.getByTestId('settings-page')).toBeVisible()
  await expect(old.getByTestId('chat-page')).toHaveCount(0)
  expect(submissions).toBe(1)
})
