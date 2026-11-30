import { expect, test } from '@playwright/test'
import { e2eOwner } from './owner'

test.use({ storageState: { cookies: [], origins: [] } })

const log = (line: string) => process.stdout.write(`auth-e2e: ${line}\n`)
const secret = 'e2e-fake-credential-not-a-key-0123456789'

test('signed out, / lands on /login without app HTML; sign in, chat, settings, sign out', async ({ page, context }) => {
  const documents: Array<{ url: string; status: number; app: boolean }> = []
  page.on('response', async (response) => {
    if (response.request().resourceType() !== 'document') {return}
    const body = response.status() === 200 ? await response.text().catch(() => '') : ''
    documents.push({ url: new URL(response.url()).pathname + new URL(response.url()).search, status: response.status(), app: body.includes('data-testid="chat-page"') })
  })
  const bodies: Array<string> = []
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/')) {bodies.push(await response.text().catch(() => ''))}
  })

  await page.goto('/')
  await expect(page).toHaveURL(/\/login\?next=%2F$/)
  await expect(page.getByTestId('login')).toBeVisible()
  expect(documents.map((d) => `${d.status} ${d.url}`)).toEqual(['302 /', '200 /login?next=%2F'])
  expect(documents.some((d) => d.app)).toBe(false)
  log(`unauthenticated documents: ${JSON.stringify(documents)}`)

  await page.getByTestId('login-email').fill(e2eOwner.email)
  await page.getByTestId('login-password').fill('not the password')
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('login-error')).toHaveText('The email or password is incorrect.')

  await page.getByTestId('login-password').fill(e2eOwner.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/s\/session-[A-Za-z0-9_-]+$/)
  await expect(page.getByTestId('chat-page')).toBeVisible()
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  const cookies = await context.cookies()
  const session = cookies.find((c) => c.name === 'bangent_session')!
  const csrf = cookies.find((c) => c.name === 'bangent_csrf')!
  expect({ httpOnly: session.httpOnly, secure: session.secure, sameSite: session.sameSite, path: session.path }).toEqual({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' })
  expect({ httpOnly: csrf.httpOnly, secure: csrf.secure, sameSite: csrf.sameSite }).toEqual({ httpOnly: false, secure: true, sameSite: 'Lax' })
  log(`signed in at ${new URL(page.url()).pathname}; session cookie httpOnly=${session.httpOnly} secure=${session.secure} sameSite=${session.sameSite}`)

  const input = page.getByTestId('composer-input')
  await expect(async () => {
    await input.fill('hello after sign in')
    await expect(page.getByTestId('send-button')).toBeEnabled({ timeout: 500 })
  }).toPass()
  await page.getByTestId('send-button').click()
  await expect(page.getByTestId('assistant-message').last()).toContainText('ack: hello after sign in', { timeout: 15_000 })
  log(`fake reply: ${await page.getByTestId('assistant-message').last().innerText()}`)

  await page.goto('/settings')
  await expect(page.getByTestId('settings-page')).toHaveAttribute('aria-busy', 'false')
  await expect(page.getByTestId('settings-status')).toContainText('Current model')
  await expect(page.getByTestId('settings-status')).toContainText('fake/fake-1')
  await expect(page.getByRole('list', { name: 'Configuration files' }).getByRole('listitem')).toHaveText([
    '/tmp/bangent-chat-ui/agent/models.json', '/tmp/bangent-chat-ui/agent/settings.json',
  ])
  await expect(page.getByTestId('settings-save')).toBeDisabled()
  await page.getByTestId('settings-provider-id').fill('deepseek')
  await page.getByTestId('settings-secret').fill(secret)
  await page.getByTestId('settings-save').click()
  await expect(page.getByTestId('settings-provider')).toHaveText(/^deepseek/)
  await expect(page.getByTestId('settings-secret')).toHaveValue('')
  await page.screenshot({ path: 'test-results/settings-provider-saved.png', fullPage: true })
  await page.getByTestId('settings-provider').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByTestId('settings-provider')).toHaveCount(0)
  expect(bodies.join('\n')).not.toContain(secret)
  expect(await page.content()).not.toContain(secret)
  log('saved and removed a DeepSeek key in models.json; no API response or page carried it')

  await page.getByTestId('sign-out').click()
  await expect(page).toHaveURL(/\/login$/)
  const old = await page.request.get('/api/sessions', { headers: { cookie: `bangent_session=${session.value}` } })
  expect(old.status()).toBe(401)
  log(`old session cookie after sign out: GET /api/sessions -> ${old.status()}`)

  await page.goto('/settings')
  await expect(page).toHaveURL(/\/login\?next=%2Fsettings$/)
  log(`protected page after sign out: ${new URL(page.url()).pathname}${new URL(page.url()).search}`)
})
