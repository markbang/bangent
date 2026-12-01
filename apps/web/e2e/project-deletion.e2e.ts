import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, test } from '@playwright/test'
import { e2eWorkspace } from './owner'

for (const active of [false, true]) {
  test(`permanently delete an ${active ? 'active' : 'inactive'} project only after confirming its name`, async ({ page }) => {
    const path = mkdtempSync(join(e2eWorkspace, 'remove-me-'))
    const name = basename(path)
    const file = join(path, 'example.txt')
    writeFileSync(file, 'temporary project data')
    if (!active) {await page.setViewportSize({ width: 390, height: 844 })}
    await page.goto('/')
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    const list = active ? page.locator('aside') : page.getByTestId('sessions-sheet')
    if (!active) {await page.getByTestId('sessions-trigger').click()}
    const group = list.locator(`[data-project="${name}"]`)
    if (active) {
      await group.getByTestId('project-actions').click()
      await page.getByRole('menuitem', { name: 'New chat', exact: true }).click()
      await expect(page.getByTestId('project-picker')).toHaveText(name)
    }
    const before = page.url()
    const remove = async () => {
      await group.getByTestId('project-actions').click()
      await page.getByRole('menuitem', { name: 'Delete project', exact: true }).click()
    }
    await remove()
    const dialog = page.getByRole('dialog', { name: `Delete project ${name}?`, exact: true })
    const confirm = dialog.getByRole('button', { name: 'Delete permanently' })
    await dialog.getByRole('textbox').fill(`${name} `)
    await expect(confirm).toBeDisabled()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(existsSync(file)).toBe(true)
    await remove()
    await expect(dialog.getByRole('textbox')).toHaveValue('')
    await dialog.getByRole('textbox').fill(name)
    await confirm.click()
    await expect(dialog).toHaveCount(0)
    await expect(group).toHaveCount(0)
    expect(existsSync(path)).toBe(false)
    if (active) {await expect(page).not.toHaveURL(before)}
    else {await expect(page).toHaveURL(before)}
    await expect(page).toHaveURL((url) => url.pathname === '/')
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    await expect(page.getByTestId('empty-state')).toBeVisible()
    await page.reload()
    if (!active) {await page.getByTestId('sessions-trigger').click()}
    await expect(list.getByTestId('project-toggle').first()).toBeVisible()
    await expect(group).toHaveCount(0)
  })
}
