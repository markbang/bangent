import { expect, test } from '@playwright/test'
import type { Page, Request } from '@playwright/test'
import { ownerClient } from './owner-client'

async function visibility(page: Page, state: DocumentVisibilityState) {
  await page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
    Object.defineProperty(document, 'hidden', { configurable: true, value: value === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('online'))
  }, state)
}

test('usage follows tool messages and settlement but does not poll while waiting for an answer', async ({ page, baseURL }) => {
  const api = await ownerClient(page.context(), baseURL!)
  const { id: project } = await api.createProject({ name: 'Waiting for approval' })
  const { id } = await api.sessions.create({ project })
  let reads = 0
  page.on('response', response => {
    if (response.url().endsWith(`/sessions/${id}/stats`) && response.ok()) {reads++}
  })
  await page.goto(`/s/${id}`)
  await expect.poll(() => reads).toBe(1)
  await api.sessions.prompt(id, { text: '[[project_default: {"action":"add","text":"Meet at the gate","language":"en"}]]' })
  await expect(page.getByTestId('ask-no')).toBeVisible()
  await expect.poll(() => reads).toBe(2)
  await page.waitForTimeout(3100)
  expect(reads).toBe(2)
  await page.getByTestId('ask-no').click()
  await expect(page.getByTestId('assistant-text').last()).toContainText('Tool said:')
  await expect.poll(() => reads).toBeGreaterThan(2)
})

test('a hidden owner closes both streams, keeps the draft and catches up with a run and the rail on return', async ({ page, baseURL }) => {
  const { sessions } = await ownerClient(page.context(), baseURL!)
  const { id } = await sessions.create({ project: 'app' })
  const streams = new Set<Request>()
  let opened = 0
  let reads = 0
  page.on('request', request => {
    if (request.headers().accept === 'text/event-stream') {streams.add(request); opened++}
    if (request.url().includes('/api/sessions') && request.method() === 'GET') {reads++}
  })
  page.on('requestfailed', request => streams.delete(request))
  page.on('requestfinished', request => streams.delete(request))
  await page.goto(`/s/${id}`)
  await expect.poll(() => streams.size).toBe(2)
  const input = page.getByTestId('composer-input')
  await input.fill('still editing')
  await sessions.prompt(id, { text: `[[stream-echo]]${Array.from({ length: 24 }, (_, i) => `line ${i}`).join('\n')}` })
  await expect(page.getByTestId('assistant-message').last()).toContainText('line 1')
  await visibility(page, 'hidden')
  await expect.poll(() => streams.size).toBe(0)
  const background = reads
  await expect.poll(async () => (await sessions.get(id)).view.resultId, { timeout: 10_000 }).toBeTruthy()
  await sessions.rename(id, 'Changed on another device')
  expect(reads).toBe(background)
  await visibility(page, 'visible')
  await expect(page.getByTestId('assistant-message').last()).toContainText('line 23')
  await expect(page.locator('aside')).toContainText('Changed on another device')
  await expect(input).toHaveValue('still editing')
  await expect(page.getByTestId('user-message')).toHaveCount(1)
  expect(streams.size).toBe(2)
  expect(opened).toBe(4)
})
