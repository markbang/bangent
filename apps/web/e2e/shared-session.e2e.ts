import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const guestContextOptions = {
  storageState: { cookies: [], origins: [] },
  viewport: { width: 1024, height: 768 },
}

async function openVisible(page: Page, url: string) {
  await page.goto(url, { waitUntil: 'load' })
}

test('a guest can read long shared paths and scroll code without owner controls or private links', async ({ browser }) => {
  const guest = await browser.newContext({ ...guestContextOptions, viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark' })
  try {
    const page = await guest.newPage()
    const path = `交付/${'intertidal_'.repeat(12)}v03.txt`
    const code = `const report = '${path}'`
    await page.route('**/api/shared/sessions/shared-field-notes', route => route.fulfill({ json: {
      title: path,
      messages: [
        { role: 'user', text: `核对 ${path}` },
        { role: 'assistant', text: `[来源](/s/abcdef12-3456-4567-89ab-123456789abc) · ${path}\n\n\`\`\`ts\n${code}\n\`\`\`` },
      ],
    } }))
    await openVisible(page, '/s/shared-field-notes')
    await expect(page.getByRole('heading', { name: path })).toBeVisible()
    await expect(page.getByText('Shared chat · Read-only')).toBeVisible()
    const transcript = page.getByRole('main')
    await expect(transcript).toContainText('来源')
    const block = transcript.getByTestId('code-block').locator('pre')
    await expect(block).toHaveText(code)
    expect(await block.evaluate(node => { node.scrollLeft = node.scrollWidth; return node.scrollLeft })).toBeGreaterThan(0)
    await expect(transcript.locator('a, textarea, input, [contenteditable=true], [role=button]')).toHaveCount(0)
    await expect(transcript.getByRole('button')).toHaveCount(1)
    await expect(transcript.getByTestId('code-copy')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  } finally {await guest.close()}
})

test('shared session preserves loaded content across 5xx, network failure and timeout, recovers on online, and clears on 403/404', async ({ browser }) => {
  test.setTimeout(60_000)
  const guest = await browser.newContext(guestContextOptions)
  try {
    const page = await guest.newPage()
    const id = 'shared-resilience-check'
    let mode: 'ok' | '503' | 'offline' | 'timeout' | 'recovered' | '403' | '404' = 'ok'
    let hits = 0
    let timeoutAborted = false

    await page.route(`**/api/shared/sessions/${id}`, async (route) => {
      hits += 1
      if (mode === 'ok') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            title: 'Shared Resilience Check',
            messages: [
              { role: 'user', text: 'Keep [Attached file demo.txt] and this text.' },
              { role: 'assistant', text: 'Initial shared reply stays visible.' },
            ],
          }),
        })
        return
      }
      if (mode === '503') {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'unavailable', message: 'Temporary outage' } }),
        })
        return
      }
      if (mode === 'offline') {
        await route.abort('failed')
        return
      }
      if (mode === 'timeout') {
        const request = route.request()
        await new Promise<void>((resolve) => {
          const onFailed = (failed: typeof request) => {
            if (failed === request) {
              timeoutAborted = true
              page.off('requestfailed', onFailed)
              resolve()
            }
          }
          page.on('requestfailed', onFailed)
          setTimeout(() => {
            page.off('requestfailed', onFailed)
            resolve()
          }, 15_000)
        })
        return
      }
      if (mode === 'recovered') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            title: 'Shared Resilience Check',
            messages: [
              { role: 'user', text: 'Keep [Attached file demo.txt] and this text.' },
              { role: 'assistant', text: 'Initial shared reply stays visible.' },
              { role: 'assistant', text: 'Recovered after transient errors.' },
            ],
          }),
        })
        return
      }
      if (mode === '403') {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'forbidden', message: 'Forbidden' } }),
        })
        return
      }
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'session-not-found', message: 'Shared session not found.' } }),
      })
    })

    await openVisible(page, `/s/${id}`)
    await expect(page.getByRole('heading', { name: 'Shared Resilience Check' })).toBeVisible()
    await expect(page.getByText('Initial shared reply stays visible.', { exact: true })).toBeVisible()

    // 5xx must not clear already-displayed content.
    mode = '503'
    const hitsBefore503 = hits
    await expect.poll(() => hits, { timeout: 5000 }).toBeGreaterThan(hitsBefore503)
    await expect(page.getByRole('heading', { name: 'Shared Resilience Check' })).toBeVisible()
    await expect(page.getByText('Initial shared reply stays visible.', { exact: true })).toBeVisible()

    // Network failure must not clear already-displayed content; online triggers immediate re-poll.
    mode = 'offline'
    const hitsBeforeOffline = hits
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => hits, { timeout: 3000 }).toBeGreaterThan(hitsBeforeOffline)
    await expect(page.getByRole('heading', { name: 'Shared Resilience Check' })).toBeVisible()
    await expect(page.getByText('Initial shared reply stays visible.', { exact: true })).toBeVisible()

    // Hanging request hits client timeout, aborts, and keeps already-displayed content.
    mode = 'timeout'
    const hitsBeforeTimeout = hits
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => hits, { timeout: 3000 }).toBeGreaterThan(hitsBeforeTimeout)
    await expect.poll(() => timeoutAborted, { timeout: 14_000 }).toBe(true)
    await expect(page.getByRole('heading', { name: 'Shared Resilience Check' })).toBeVisible()
    await expect(page.getByText('Initial shared reply stays visible.', { exact: true })).toBeVisible()

    // Coming back online immediately fetches updated content.
    mode = 'recovered'
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(page.getByText('Recovered after transient errors.', { exact: true })).toBeVisible({ timeout: 3000 })
    if (process.env.SHARED_SESSION_SCREENSHOT) {
      await page.screenshot({ path: process.env.SHARED_SESSION_SCREENSHOT, fullPage: true })
    }

    // 403 clears content, shows unavailable state and stops polling.
    mode = '403'
    await expect(page.getByRole('heading', { name: 'Session not shared' })).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('Initial shared reply stays visible.')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible()
    const hitsAfter403 = hits
    await page.waitForTimeout(2200)
    expect(hits).toBe(hitsAfter403)

    // 404 also clears content and stops polling on a freshly loaded session.
    mode = 'ok'
    await page.reload()
    await expect(page.getByText('Initial shared reply stays visible.', { exact: true })).toBeVisible()
    mode = '404'
    await expect(page.getByRole('heading', { name: 'Session not shared' })).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('Initial shared reply stays visible.')).toHaveCount(0)
    const hitsAfter404 = hits
    await page.waitForTimeout(2200)
    expect(hits).toBe(hitsAfter404)
  } finally {
    await guest.close()
  }
})

test('switching shared sessions clears previous content and ignores stale responses', async ({ browser }) => {
  test.setTimeout(30_000)
  const guest = await browser.newContext(guestContextOptions)
  try {
    const page = await guest.newPage()
    let releaseStaleAlpha: (() => void) | undefined
    let alphaCalls = 0

    await page.route('**/api/shared/sessions/session-alpha', async (route) => {
      alphaCalls += 1
      if (alphaCalls === 1) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            title: 'Alpha Session',
            messages: [{ role: 'assistant', text: 'alpha-only-message' }],
          }),
        })
        return
      }
      // Second poll stays in-flight while navigating to session-beta.
      await new Promise<void>((resolve) => {
        releaseStaleAlpha = resolve
      })
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Stale Alpha Overwrite',
          messages: [{ role: 'assistant', text: 'stale-alpha-message' }],
        }),
      }).catch(() => {})
    })

    await page.route('**/api/shared/sessions/session-beta', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Beta Session',
          messages: [{ role: 'assistant', text: 'beta-only-message' }],
        }),
      })
    })

    await openVisible(page, '/s/session-alpha')
    await expect(page.getByRole('heading', { name: 'Alpha Session' })).toBeVisible()
    await expect(page.getByText('alpha-only-message', { exact: true })).toBeVisible()

    // Wait for the second poll of session-alpha to be in flight.
    await expect.poll(() => alphaCalls, { timeout: 5000 }).toBeGreaterThanOrEqual(2)

    // Navigate to session-beta, then release the stale session-alpha response.
    await openVisible(page, '/s/session-beta')
    await expect(page.getByRole('heading', { name: 'Beta Session' })).toBeVisible()
    await expect(page.getByText('beta-only-message', { exact: true })).toBeVisible()
    await expect(page.getByText('alpha-only-message')).toHaveCount(0)

    releaseStaleAlpha?.()
    await page.waitForTimeout(500)
    await expect(page.getByRole('heading', { name: 'Beta Session' })).toBeVisible()
    await expect(page.getByText('stale-alpha-message')).toHaveCount(0)
  } finally {
    await guest.close()
  }
})

test('hidden shared tab does not poll on initial load or in background, resumes once on foreground without stacking', async ({ browser }) => {
  test.setTimeout(30_000)
  const guest = await browser.newContext(guestContextOptions)
  try {
    const page = await guest.newPage()
    await page.addInitScript(() => {
      let state: DocumentVisibilityState = 'hidden'
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => state,
      })
      window.addEventListener('test-visibility-hidden', () => {
        state = 'hidden'
        document.dispatchEvent(new Event('visibilitychange'))
      })
      window.addEventListener('test-visibility-visible', () => {
        state = 'visible'
        document.dispatchEvent(new Event('visibilitychange'))
      })
    })

    const id = 'shared-visibility-check'
    let hits = 0
    let active = 0
    let maxConcurrent = 0
    let version = 1

    await page.route(`**/api/shared/sessions/${id}`, async (route) => {
      hits += 1
      active += 1
      maxConcurrent = Math.max(maxConcurrent, active)
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 150)
      })
      active -= 1
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Visibility Shared Session',
          messages: [{ role: 'assistant', text: `version-${version}` }],
        }),
      })
    })

    // First open while already hidden: zero polls even after waiting and firing online.
    await openVisible(page, `/s/${id}`)
    await page.waitForTimeout(2200)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.waitForTimeout(400)
    expect(hits).toBe(0)

    // Returning to foreground immediately fetches once.
    await page.evaluate(() => window.dispatchEvent(new Event('test-visibility-visible')))
    await expect(page.getByText('version-1', { exact: true })).toBeVisible({ timeout: 3000 })
    expect(hits).toBe(1)

    // Hiding again pauses polling completely.
    await page.evaluate(() => window.dispatchEvent(new Event('test-visibility-hidden')))
    await page.waitForTimeout(200)
    const hitsWhileHidden = hits
    await page.waitForTimeout(2500)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.waitForTimeout(300)
    expect(hits).toBe(hitsWhileHidden)

    // Returning to foreground + repeated online events must not stack concurrent requests or duplicate poll chains.
    version = 2
    await page.evaluate(() => {
      window.dispatchEvent(new Event('test-visibility-visible'))
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('online'))
    })
    await expect(page.getByText('version-2', { exact: true })).toBeVisible({ timeout: 3000 })
    const hitsAfterResume = hits
    await page.waitForTimeout(2000)
    // One poll chain at 1500ms interval (+ 150ms response) can fire at most 1-2 times in 2000ms, never stacked.
    expect(hits - hitsAfterResume).toBeLessThanOrEqual(2)
    expect(maxConcurrent).toBe(1)
  } finally {
    await guest.close()
  }
})

test('cancelled background request settling after resume does not disrupt new request timeout or recovery', async ({ browser }) => {
  test.setTimeout(35_000)
  const guest = await browser.newContext(guestContextOptions)
  try {
    const page = await guest.newPage()
    const id = 'shared-cancel-race'
    await page.addInitScript((sessionId: string) => {
      let visibility: DocumentVisibilityState = 'visible'
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => visibility,
      })
      window.addEventListener('test-visibility-hidden', () => {
        visibility = 'hidden'
        document.dispatchEvent(new Event('visibilitychange'))
      })
      window.addEventListener('test-visibility-visible', () => {
        visibility = 'visible'
        document.dispatchEvent(new Event('visibilitychange'))
      })

      let calls = 0
      let releaseCall2: null | (() => void) = null
      window.addEventListener('test-release-call2', () => {
        releaseCall2?.()
        releaseCall2 = null
      })

      const nativeFetch = window.fetch.bind(window)
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        writable: true,
        value: (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : 'href' in input ? input.href : input.url
          if (!url.includes(`/api/shared/sessions/${sessionId}`)) {
            return nativeFetch(input, init)
          }
          calls += 1
          document.documentElement.dataset.raceCalls = String(calls)
          const n = calls
          if (n === 1) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  title: 'Cancel Race Session',
                  messages: [{ role: 'assistant', text: 'initial-message' }],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              ),
            )
          }
          if (n === 2) {
            const signal = init?.signal
            signal?.addEventListener('abort', () => {
              document.documentElement.dataset.call2Aborted = '1'
            })
            return new Promise<Response>((_, reject) => {
              releaseCall2 = () => {
                reject(new DOMException('Aborted', 'AbortError'))
              }
            })
          }
          if (n === 3) {
            const signal = init?.signal
            return new Promise<Response>((_, reject) => {
              const onAbort = () => {
                document.documentElement.dataset.call3TimedOut = '1'
                reject(new DOMException('Aborted', 'AbortError'))
              }
              if (signal?.aborted) {
                onAbort()
                return
              }
              signal?.addEventListener('abort', onAbort, { once: true })
            })
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                title: 'Cancel Race Session',
                messages: [
                  { role: 'assistant', text: 'initial-message' },
                  { role: 'assistant', text: 'recovered-after-race' },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          )
        },
      })
    }, id)

    const readRace = () =>
      page.evaluate(() => ({
        calls: Number(document.documentElement.dataset.raceCalls ?? '0'),
        call2Aborted: document.documentElement.dataset.call2Aborted === '1',
        call3TimedOut: document.documentElement.dataset.call3TimedOut === '1',
      }))

    await openVisible(page, `/s/${id}`)
    await expect(page.getByRole('heading', { name: 'Cancel Race Session' })).toBeVisible()
    await expect(page.getByText('initial-message', { exact: true })).toBeVisible()

    // Wait for poll #2 to be in flight, then hide the tab to cancel it.
    await expect.poll(async () => (await readRace()).calls, { timeout: 5000 }).toBe(2)
    await page.evaluate(() => window.dispatchEvent(new Event('test-visibility-hidden')))
    await expect.poll(async () => (await readRace()).call2Aborted, { timeout: 2000 }).toBe(true)

    // Resume visibility BEFORE poll #2 settles so poll #3 starts while poll #2's promise is still pending.
    await page.evaluate(() => window.dispatchEvent(new Event('test-visibility-visible')))
    await expect.poll(async () => (await readRace()).calls, { timeout: 2000 }).toBe(3)

    // Now let cancelled poll #2 settle; it must not clear poll #3's timeout or disturb state.
    await page.evaluate(() => window.dispatchEvent(new Event('test-release-call2')))
    await expect(page.getByText('initial-message', { exact: true })).toBeVisible()

    // Hanging poll #3 must still hit its own 10s client timeout, keep loaded content, and recover on retry #4.
    await expect.poll(async () => (await readRace()).call3TimedOut, { timeout: 14_000 }).toBe(true)
    await expect(page.getByText('initial-message', { exact: true })).toBeVisible()
    await expect(page.getByText('recovered-after-race', { exact: true })).toBeVisible({ timeout: 8000 })
  } finally {
    await guest.close()
  }
})
