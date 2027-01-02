import { expect, test } from '@playwright/test'

test('system appearance follows the device; an override survives reload and resets across tabs', async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  const menu = page.getByTestId('workspace-actions')
  const toLight = page.getByRole('menuitem', { name: 'Switch to light theme' })
  const toDark = page.getByRole('menuitem', { name: 'Switch to dark theme' })
  const body = page.locator('body')
  await menu.click()
  await expect(toLight).toBeVisible()
  const dark = await body.evaluate((node) => getComputedStyle(node).backgroundColor)
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(toDark).toBeVisible()
  const light = await body.evaluate((node) => getComputedStyle(node).backgroundColor)
  expect(dark).not.toBe(light)

  await toDark.click()
  await page.reload()
  await menu.click()
  await expect(toLight).toBeVisible()
  await expect(body).toHaveCSS('background-color', dark)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(body).toHaveCSS('background-color', dark)
  const settings = await context.newPage()
  await settings.emulateMedia({ colorScheme: 'light' })
  await settings.route('**/*.js', (route) => route.abort())
  await settings.goto('/settings')
  const other = settings.locator('body')
  await expect(other).toHaveCSS('background-color', dark)
  await expect(settings.getByTestId('settings-page')).toBeVisible()
  await expect(settings.getByTestId('settings-theme')).toBeVisible()
  await expect(settings.getByTestId('settings-page')).toHaveAttribute('inert', '')
  await expect(settings.getByTestId('settings-model')).toHaveCount(0)
  await settings.unroute('**/*.js')
  await settings.reload()
  await expect(settings.getByTestId('settings-page')).toBeVisible()
  await expect(settings.getByTestId('settings-theme').getByRole('radio', { name: 'Dark' })).toBeChecked()
  await toLight.click()
  await expect(other).toHaveCSS('background-color', light)
  await settings.emulateMedia({ colorScheme: 'dark' })
  await expect(other).toHaveCSS('background-color', dark)
  await expect(body).toHaveCSS('background-color', light)
})

test.describe('touch settings', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('refresh keeps keyboard focus and a failed check leaves the last result readable', async ({ page }) => {
    await page.goto('/settings')
    await page.getByTestId('settings-nav-diagnostics').tap()
    const run = page.getByTestId('diagnostics-run')
    await run.focus()
    const idle = await run.evaluate(button => getComputedStyle(button).backgroundColor)
    await page.keyboard.down('Space')
    await expect(run).not.toHaveCSS('background-color', idle)
    await page.keyboard.up('Space')
    const result = page.getByTestId('diagnostics-list')
    await expect(result).toBeVisible({ timeout: 10_000 })
    await expect(run).toBeFocused()
    const report = await result.innerText()
    await page.route('**/api/settings/diagnostics', route => route.fulfill({ status: 503 }), { times: 1 })
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('diagnostics-error')).toBeVisible()
    await expect(result).toHaveText(report, { useInnerText: true })
    await expect(run).toBeFocused()
  })

  test('Home mounting warns only for incompatible devices and clears on upgrade', async ({ page }) => {
    const legacy = { id: 'one', name: 'Laptop', platform: 'linux', arch: 'x64', online: true, busy: false, storage: [], environment: true }
    let upgraded = false
    let mount = false
    await page.route('**/api/settings', route => route.fulfill({ json: {
      computer: true, provider: 'fake', status: 'needs-setup', model: null, models: [], providers: [], modelOverrides: {}, agentDir: 'Cloudflare',
    } }))
    await page.route('**/api/computer', route => route.fulfill({ json: { projects: [], attachments: 0, indexBytes: 0, s3: false } }))
    await page.route('**/api/nodes', route => route.fulfill({ json: { nodes: [upgraded ? { ...legacy, piHome: true } : legacy] } }))
    await page.route('**/api/settings/pi-resources', route => {
      const request = route.request()
      if (request.method() === 'PUT') {mount = request.postDataJSON().mount}
      return route.fulfill({ json: { home: 'home', revision: '1', hash: '', mount, inherited: {}, switches: {}, detected: [], skipped: [] } })
    })
    await page.goto('/settings')
    const visit = async (section: string) => {
      await page.getByRole('button', { name: 'Settings', exact: true }).tap()
      await page.getByTestId(`settings-nav-${section}`).tap()
    }
    await page.getByTestId('settings-nav-devices').tap()
    await expect(page.getByText('Laptop', { exact: true })).toBeVisible()
    await visit('extensions')
    await page.getByText('Mount on execution devices', { exact: true }).tap()
    const toggle = page.getByText('Include Home resources with commands', { exact: true })
    const warning = page.getByText(/No online device supports Home/)
    const device = page.getByText(/upgrade to bangent-node 0\.5\.0/)
    await expect(device).toHaveCount(0)
    await toggle.tap()
    await expect(warning).toBeVisible()
    await visit('devices')
    await expect(device).toBeVisible()
    await visit('extensions')
    await toggle.tap()
    await expect(device).toHaveCount(0)
    await toggle.tap()
    await expect(warning).toBeVisible()
    upgraded = true
    await visit('devices')
    await page.getByRole('button', { name: 'Refresh', exact: true }).tap()
    await expect(warning).toHaveCount(0)
    await expect(device).toHaveCount(0)
    expect(mount).toBe(true)
  })

  test('switch languages, install a long package and remove only that row', async ({ page }) => {
    const name = `@example/pi-${'long'.repeat(16)}`
    const other = { name: 'pi-local', version: '1.0.0' }
    const writes: Array<{ method: string; name: string }> = []
    await page.route('**/api/settings/extensions', route => {
      const request = route.request()
      const method = request.method()
      if (method !== 'GET') {writes.push({ method, name: request.postDataJSON().name })}
      return route.fulfill({ json: { extensions: method === 'POST' ? [other, { name, version: '2.0.0' }] : [other] } })
    })
    await page.goto('/settings')
    await page.getByTestId('settings-nav-general').tap()
    const chinese = page.getByRole('radio', { name: '中文' })
    await chinese.tap()
    await expect(chinese).toBeChecked()
    for (const target of [chinese, page.getByTestId('sign-out')]) {
      await expect(target).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
      const { width, height } = await target.evaluate(element => element.getBoundingClientRect())
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(44)
    }
    const back = page.getByRole('button', { name: '设置', exact: true })
    await back.tap()
    await page.getByTestId('settings-nav-models').tap()
    await expect(page.getByRole('button', { name: '显示模型列表' })).toBeVisible()
    await back.tap()
    await page.getByTestId('settings-nav-extensions').tap()
    const field = page.getByLabel('npm 包名')
    await field.fill(name)
    const install = page.getByRole('button', { name: '安装扩展' })
    await install.tap()
    await expect(field).toHaveValue('')
    const remove = page.getByRole('button', { name: `移除 ${name}`, exact: true })
    for (const target of [field, install, remove]) {
      await expect(target).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
      const { width, height } = await target.evaluate(element => element.getBoundingClientRect())
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(44)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    await remove.tap()
    await expect(remove).toHaveCount(0)
    await expect(page.getByRole('button', { name: '移除 pi-local' })).toBeEnabled()
    expect(writes).toEqual([{ method: 'POST', name }, { method: 'DELETE', name }])
  })
})

test('a scoped preview keeps its palette in lists, menus and dialogs; sample changes stay in that pane', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/theme')
  const dark = page.getByRole('region', { name: 'Dark', exact: true })
  const light = page.getByRole('region', { name: 'Light', exact: true })
  const ink = await dark.evaluate((node) => getComputedStyle(node).color)
  expect(await light.evaluate((node) => getComputedStyle(node).color)).not.toBe(ink)
  await dark.getByRole('button', { name: 'Show options' }).click()
  const options = page.getByRole('listbox')
  await expect(options).toHaveCSS('color', ink)
  await options.getByRole('option', { name: 'src/editor/history.ts' }).click()
  const review = dark.getByRole('button', { name: 'Review diff' })
  await review.click()
  const dialog = page.getByRole('dialog', { name: 'src/editor/history.ts' })
  await expect(dialog).toHaveCSS('color', ink)
  await expect(dialog).toHaveCSS('color-scheme', 'dark')
  await expect(dialog).toContainText('+history.restore(path)')
  await page.keyboard.press('Escape')
  await expect(review).toBeFocused()
  await dark.getByRole('button', { name: 'Diff', exact: true }).click()
  await expect(page.getByRole('menu')).toHaveCSS('color', ink)
  await page.getByRole('menuitem', { name: 'Terminal' }).click()
  await dark.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect(dark.getByRole('button', { name: 'Applied' })).toBeDisabled()
  await expect(dark.locator('pre').first()).toContainText('history.restore(path)')
  await expect(light.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled()
  await dark.getByRole('button', { name: 'Undo' }).click()
  await expect(dark.locator('pre').first()).toContainText('history.clear()')
  await page.getByRole('button', { name: '中文' }).click()
  await expect(page.getByRole('region', { name: '深色' }).getByRole('combobox', { name: '文件' })).toBeVisible()
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
})

test('the app loads Geist Sans and Geist Mono from its own origin', async ({ page, baseURL }) => {
  const fonts: Array<{ origin: string; status: number }> = []
  page.on('response', (r) => {
    if (r.request().resourceType() === 'font') {fonts.push({ origin: new URL(r.url()).origin, status: r.status() })}
  })
  const finished = new Set<string>()
  page.on('requestfinished', request => {
    if (request.resourceType() !== 'font') {return}
    const response = request.existingResponse()
    if (response?.status() === 200 && !response.fromServiceWorker()) {finished.add(response.url())}
  })
  await page.goto('/theme')
  const heading = page.getByRole('heading', { name: 'Appearance' })
  const command = page.getByText('bun run build', { exact: true }).first()
  const specimens = [
    [heading, '[data-testid="theme-page"] > header > h1', 'Geist'],
    [command, '[data-testid="theme-light-type"] > div > div:last-child > span:first-child', 'Geist Mono'],
  ] as const
  await expect(page.locator('body:not([inert]) [data-testid="theme-page"]:not([inert])')).toBeVisible()
  for (const [locator, selector] of specimens) {
    await expect(locator.and(page.locator(selector))).toBeVisible()
  }
  await page.evaluate(() => document.fonts.ready.then(() => {}))
  const loaded = await page.evaluate(() => [...document.fonts].flatMap((f) => f.status === 'loaded' ? [f.family.replaceAll('"', '')] : []))
  expect(loaded).toEqual(expect.arrayContaining(['Geist', 'Geist Mono']))
  expect(fonts.length).toBeGreaterThanOrEqual(2)
  expect(fonts.every((f) => f.origin === new URL(baseURL!).origin && f.status === 200)).toBe(true)
  await expect.poll(() => [...finished]).toEqual(expect.arrayContaining([
    new URL('/assets/geist-1.9.2/Geist.woff2', baseURL).href,
    new URL('/assets/geist-1.9.2/GeistMono.woff2', baseURL).href,
  ]))
  await expect(heading).toHaveCSS('font-family', /^Geist,/)
  await expect(command).toHaveCSS('font-family', /^"Geist Mono",/)

  // An optional face can load without replacing the fallback used for these glyphs.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 })
  for (const [, selector, familyName] of specimens) {
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    const { fonts: rendered } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
    const used = rendered.filter(font => font.glyphCount > 0)
    expect(used.length).toBeGreaterThan(0)
    for (const font of used) {
      expect(font).toMatchObject({ familyName, isCustomFont: true })
    }
  }
})

test('blocked fonts do not prevent picking a file or reading Chinese on a narrow screen', async ({ page }) => {
  let blocked = 0
  await page.route('**/*.woff2', (route) => { blocked++; return route.abort() })
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/theme')
  await page.getByRole('button', { name: '中文' }).click()
  const pane = page.getByTestId('theme-light')
  const field = pane.getByRole('combobox', { name: '文件' })
  await pane.getByRole('button', { name: '显示选项' }).click()
  await page.getByRole('option', { name: 'src/editor/history.ts' }).click()
  await expect(field).toHaveValue('src/editor/history.ts')
  await pane.getByRole('button', { name: '查看差异' }).click()
  await expect(page.getByRole('dialog')).toContainText('history.restore(path)')
  await page.keyboard.press('Escape')
  expect(blocked).toBeGreaterThan(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false, colorScheme: 'dark' })
  test('the document adopts the system palette before hydration', async ({ page }) => {
    await page.goto('/theme')
    const body = page.locator('body')
    await expect(page.getByTestId('theme-page')).toHaveAttribute('inert', '')
    for (const mode of ['light', 'dark']) {
      await expect(page.locator(`[data-theme="${mode}"]`).getByTestId(`theme-${mode}-controls`)).toBeVisible()
    }
    const graphite = await page.locator('[data-theme="dark"]').evaluate((node) => getComputedStyle(node).backgroundColor)
    const paper = await page.locator('[data-theme="light"]').evaluate((node) => getComputedStyle(node).backgroundColor)
    expect(paper).not.toBe(graphite)
    await expect(body).toHaveCSS('background-color', graphite)
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(body).toHaveCSS('background-color', paper)
  })
})

for (const width of [1440, 390]) {
  test(`visiting settings preserves the project editor, attachment and history at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/?project=app')
    const draft = page.getByTestId('composer-input')
    await draft.fill('Keep the report and the attachment together')
    await page.getByTestId('attach-input').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
    if (width < 900) {await page.getByTestId('sessions-trigger').click()}
    await page.getByTestId(width < 900 ? 'open-settings-sheet' : 'open-settings').click()
    await expect(page).toHaveURL('/settings')
    await page.getByTestId('settings-nav-models').click()
    await expect(page.getByTestId('settings-model')).toBeVisible()
    if (width < 900) {await page.goBack()}
    await page.getByRole('button', { name: 'Back to chat' }).click()
    await expect(page).toHaveURL('/?project=app')
    await expect(draft).toHaveValue('Keep the report and the attachment together')
    await expect(page.getByTestId('attachment-name')).toHaveText('notes.txt')
  })
}
