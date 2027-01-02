import { expect, test } from '@playwright/test'
import { ownerClient } from './owner-client'

test('session monitor follows a queued job, distinguishes job from machine totals and retires on completion', async ({ page }) => {
  const api = await ownerClient(page.context(), 'http://127.0.0.1:3100')
  const { id } = await api.sessions.create({ project: 'app' })
  await api.sessions.prompt(id, { text: 'Watch a build' })
  await expect.poll(async () => (await api.sessions.get(id)).view.resultId).toBeTruthy()
  await page.route('**/api/config', route => route.fulfill({ json: { computer: true } }))
  let phase = 'queued'
  await page.route(`**/api/nodes/activity?session=${id}`, route => {
    const at = Date.now()
    const job = { jobId: 'job', state: phase, node: 'Laptop', online: true, slots: null, running: 2, position: 3,
      metrics: { at, cores: 2.5, cpu: 40, used: 4 * 1024 ** 3, total: 8 * 1024 ** 3 },
      task: phase === 'running' ? { at, cpu: 125, used: 128 * 1024 ** 2 } : undefined }
    return route.fulfill({ json: { jobs: phase === 'finished' ? [] : [job], nodes: [
      { id: 'one', name: 'Laptop', version: '1.0.0', online: true, running: 0, queued: 0, metrics: job.metrics },
    ] } })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/s/${id}`)
  const summary = page.getByTestId('node-activity')
  await expect(summary).toContainText('Queue position 3')
  phase = 'running'
  await expect(summary).toContainText('Job CPU 125%')
  await summary.click()
  await expect(page.getByText('Active jobs: 2')).toBeVisible()
  await expect(page.getByText('128 MiB', { exact: true }).last()).toBeVisible()
  await expect(page.getByText('Node CPU 40% · 2.5 vCPU')).toBeVisible()
  await expect(page.getByRole('img', { name: /Last minute/ })).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.getByRole('img', { name: /CPU · Last minute/ }).locator('polyline')).toHaveAttribute('points', / /)
  await page.keyboard.press('Escape')
  await expect(summary).toBeFocused()
  phase = 'finished'
  await expect(summary).toHaveCount(0)
  await page.getByTestId('node-summary').click()
  await expect(page.getByText('v1.0.0', { exact: false })).toBeVisible()
  await expect(page.getByText('CPU 40% · 2.5 vCPU')).toBeVisible()
})
