import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, test as base } from '@playwright/test'
import { diagnoseDeletion, stages } from './deletion-diagnostics'
import { e2eWorkspace } from './owner'

for (const active of [false, true]) {
  const test = active ? base : base.extend({ page: diagnoseDeletion })
  test(`permanently delete an ${active ? 'active' : 'inactive'} project only after confirming its name`, async ({ page }) => {
    const mark = stages.get(page)
    const path = mkdtempSync(join(e2eWorkspace, 'remove-me-'))
    const name = basename(path)
    const file = join(path, 'example.txt')
    writeFileSync(file, 'temporary project data')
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
    const remove = async () => {
      mark?.('actions')
      await rail.getByTestId('project-actions').click()
      mark?.('menu')
      await page.getByRole('menuitem', { name: 'Delete project', exact: true }).click()
    }

    mark?.('scope')
    await scope(name)
    await expect(rail.getByTestId('scope-trigger')).toHaveText(name)
    await expect(page.getByTestId('project-picker')).toHaveText(name)
    await remove()
    const dialog = page.getByRole('dialog', { name: `Delete project ${name}?`, exact: true })
    const confirm = dialog.getByRole('button', { name: 'Delete permanently' })
    mark?.('invalidName')
    await dialog.getByRole('textbox').fill(`${name} `)
    await expect(confirm).toBeDisabled()
    mark?.('cancel')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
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
    mark?.('done')
  })
}
