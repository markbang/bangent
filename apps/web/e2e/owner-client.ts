import { writeFile } from 'node:fs/promises'
import { createClient, csrfCookie, csrfHeader } from '@bangent/sdk'
import { expect, test } from '@playwright/test'
import type { BrowserContext, Page } from '@playwright/test'
import { e2eOwner } from './owner'

const generation = 'x-bangent-login-generation'

export async function ownerHeaders(context: BrowserContext, origin: string): Promise<Record<string, string>> {
  const token = (await context.cookies(origin)).find(cookie => cookie.name === csrfCookie)?.value
  const headers = { origin }
  if (!token) {return headers}
  const response = await context.request.get('/api/auth/me', { headers: { [csrfHeader]: token } })
  if (response.status() === 401) {return headers}
  expect(response.ok()).toBe(true)
  const value = response.headers()[generation]
  if (!value) {throw new Error('Missing login generation')}
  return { ...headers, [csrfHeader]: token, [generation]: value }
}

export async function loginOwner(context: BrowserContext, origin: string) {
  const headers = await ownerHeaders(context, origin)
  const response = await context.request.post('/api/auth/login', { headers, data: e2eOwner })
  expect(response.ok()).toBe(true)
  const issued = response.headers()[generation]
  if (!issued || issued === headers[generation]) {throw new Error('Expected a new login generation')}
}

/** One immutable cookie/header snapshot for the lifetime of this fixture client. */
export async function ownerClient(context: BrowserContext, origin: string) {
  const headers = await ownerHeaders(context, origin)
  if (!headers[generation]) {throw new Error('Expected an authenticated owner')}
  const cookies = await context.cookies(origin)
  const cookie = cookies.map(({ name, value }) => `${name}=${value}`).join('; ')
  return createClient({ baseUrl: origin, fetch: (input, init) => {
    const outgoing = new Headers(init.headers)
    for (const [name, value] of Object.entries(headers)) {outgoing.set(name, value)}
    outgoing.set('cookie', cookie)
    return fetch(input, { ...init, headers: outgoing })
  } })
}

declare const recordRetirement: (state: unknown) => void

/** Sample in the old document, before navigation or React cleanup can conceal a leak. */
export async function watchRetirement(page: Page) {
  const sample = Promise.withResolvers<unknown>()
  await page.exposeFunction('recordRetirement', sample.resolve)
  await page.evaluate(() => {
    window.addEventListener('bangent:login-ended', () => {
      const visible = Array.from(document.querySelectorAll('aside, main, [data-testid="command-palette"], [data-testid="assistant-message"], [data-testid="composer-input"]'))
        .filter(node => node.checkVisibility({ visibilityProperty: true })).map(node => node.tagName)
      recordRetirement({ title: document.title, inert: document.body.inert, hidden: getComputedStyle(document.body).visibility === 'hidden', visible })
    }, { once: true })
  })
  return async () => {
    const result = await sample.promise
    expect(result).toEqual({ title: 'bangent', inert: true, hidden: true, visible: [] })
    await writeFile(test.info().outputPath('retirement.json'), JSON.stringify(result))
  }
}

export async function signInAgain(page: Page) {
  const button = page.getByRole('button', { name: 'Sign in again' })
  await expect(button).toBeVisible()
  await expect(page.getByTestId('chat-page')).toHaveCount(0)
  await button.click()
  await expect(page).toHaveURL('/login?reauth=1')
  await page.getByTestId('login-email').fill(e2eOwner.email)
  await page.getByTestId('login-password').fill(e2eOwner.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL('/')
}
