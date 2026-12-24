import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, test as base } from '@playwright/test'
import type { Locator } from '@playwright/test'
import { diagnoseDeletion, stages } from './deletion-diagnostics'
import { e2eWorkspace } from './owner'

for (const mode of ['inactive', 'active', 'overlap']) {
  const active = mode === 'active'
  const overlap = mode === 'overlap'
  const test = active ? base : base.extend({ page: diagnoseDeletion })
  const title = overlap ? 'cancel project deletion while the sessions sheet slides behind the button' : `permanently delete an ${mode} project only after confirming its name`
  test(title, async ({ page }) => {
    const mark = stages.get(page)
    const path = mkdtempSync(join(e2eWorkspace, 'remove-me-'))
    const name = basename(path)
    const file = join(path, 'example.txt')
    writeFileSync(file, 'temporary project data')
    const sibling = join(e2eWorkspace, 'app', 'README.md')
    const original = readFileSync(sibling, 'utf8')
    if (overlap) {await page.clock.install()}
    if (!active) {await page.setViewportSize({ width: 390, height: 844 })}
    mark?.('navigate')
    await page.goto('/')
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    const rail = active ? page.locator('aside') : page.getByTestId('sessions-sheet')
    mark?.('open')
    if (!active) {await page.getByTestId('sessions-trigger').click()}

    /** Points the rail at `project`, the only place a project's actions live. */
    const scope = async (project: string) => {
      await rail.getByTestId('scope-trigger').click()
      await page.getByTestId('scope-picker').locator(`[data-scope="${project}"]`).click()
      await expect(page.getByTestId('scope-picker')).toHaveCount(0)
    }
    const remove = async (holdExit = false) => {
      mark?.('actions')
      await rail.getByTestId('project-actions').click()
      const item = page.getByRole('menuitem', { name: 'Delete project', exact: true })
      if (holdExit) {await expect(item).toBeVisible()}
      const exit = holdExit ? await observeExit(rail) : undefined
      mark?.('menu')
      await item.click()
      return exit
    }

    mark?.('scope')
    await scope(name)
    await expect(rail.getByTestId('scope-trigger')).toHaveText(name)
    await expect(page.getByTestId('project-picker')).toHaveText(name)
    const exit = await remove(overlap)
    const dialog = page.getByRole('dialog', { name: `Delete project ${name}?`, exact: true })
    const confirm = dialog.getByRole('button', { name: 'Delete permanently' })
    mark?.('invalidName')
    await dialog.getByRole('textbox').fill(`${name} `)
    await expect(confirm).toBeDisabled()
    if (exit) {await expect(dialog.getByRole('textbox')).toBeFocused()}
    mark?.('cancel')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    if (exit) {
      await page.clock.setSystemTime(Date.now())
      await page.clock.resume()
      expect(await exit.evaluate(result => result())).toEqual({ foreground: true, exiting: true, overlap: true, clicked: true })
      await expect(dialog).toHaveCount(0)
      await expect(rail.getByTestId('scope-trigger')).toHaveText(name)
    }
    mark?.('checkFile')
    expect(existsSync(file)).toBe(true)
    await remove()
    mark?.('confirmName')
    await expect(dialog.getByRole('textbox')).toHaveValue('')
    await dialog.getByRole('textbox').fill(name)
    mark?.('confirm')
    await confirm.click()
    mark?.('verify')
    await expect(dialog).toHaveCount(0)
    expect(existsSync(path)).toBe(false)
    await expect(page).toHaveURL((url) => url.pathname === '/' && url.searchParams.get('project') === null)
    if (!active) {await page.getByTestId('sessions-trigger').click()}
    await expect(rail.getByTestId('scope-trigger')).toHaveText('All projects')
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    await expect(page.getByTestId('empty-state')).toBeVisible()
    mark?.('reload')
    await page.reload()
    if (!active) {await page.getByTestId('sessions-trigger').click()}
    await rail.getByTestId('scope-trigger').click()
    await expect(page.getByTestId('scope-picker').locator(`[data-scope="${name}"]`)).toHaveCount(0)
    await expect(page.getByTestId('scope-picker').locator('[data-scope="app"]')).toHaveCount(1)
    expect(readFileSync(sibling, 'utf8')).toBe(original)
    mark?.('done')
  })
}

async function observeExit(rail: Locator) {
  // Pause the SDK's exit fallback without advancing its frame clock past the native animation timeline.
  const now = Date.now()
  await rail.page().clock.setFixedTime(now)
  await rail.page().clock.pauseAt(now)
  return rail.evaluateHandle(sheet => {
    const result = { foreground: false, exiting: false, overlap: false, clicked: false }
    const observer = new MutationObserver(() => {
      observer.disconnect()
      const slide = sheet.getAnimations()[0]
      if (!slide?.effect) {return}
      slide.pause()
      slide.currentTime = Number(slide.effect.getComputedTiming().duration) / 10
      window.addEventListener('pointerdown', event => {
        const button = document.querySelector('[role="dialog"] form button[type="button"]:enabled')
        const { left, right, top, bottom } = sheet.getBoundingClientRect()
        result.foreground = event.isTrusted && event.pointerType === 'mouse' && !!button &&
          event.composedPath().includes(button) && !sheet.contains(button) && !button.closest('[inert]')
        result.exiting = sheet.hasAttribute('data-ending-style') && slide.playState === 'paused' && left < 0
        result.overlap = sheet.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom
        button?.addEventListener('click', click => {result.clicked = click.isTrusted}, { once: true })
      }, { capture: true, once: true })
    })
    observer.observe(sheet, { attributeFilter: ['data-ending-style'] })
    return () => result
  })
}
