import { expect, test } from '@playwright/test'
import type { Page, Request } from '@playwright/test'
import { ownerClient } from './owner-client'

// Observe the active option on the key itself, without waiting for filtering between fill and Enter.
function watchCommands(page: Page) {
  return page.evaluateHandle(() => {
    const choices: Array<[string, string | undefined]> = []
    window.addEventListener('keydown', event => {
      if (!event.isTrusted || event.key !== 'Enter') {return}
      const input = document.querySelector<HTMLInputElement>('input[data-testid="command-input"]')
      if (!input || event.target !== input) {return}
      const item = document.getElementById(input.getAttribute('aria-activedescendant') ?? '')
      choices.push([input.value, item?.matches('[data-testid="command-item"][aria-selected="true"][data-highlighted]') ? item.innerText.trim() : undefined])
    }, true)
    return choices
  })
}

async function outcome(request: Request) {
  const response = await request.response()
  if (!response) {return request.failure()?.errorText}
  await response.finished()
  return response.status()
}

test.use({ viewport: { width: 1440, height: 900 } })

for (const fail of [false, true]) {
  test(`immediate palette restore with a late archive reply ${fail ? 'reports a network failure and rolls back' : 'restores the same session once'}`, async ({ page, context, baseURL }) => {
    const api = await ownerClient(context, baseURL!)
    const { id: project } = await api.createProject({ name: `Ferry-${crypto.randomUUID().slice(0, 8)}` })
    const release = Promise.withResolvers<void>()
    const disconnect = Promise.withResolvers<void>()
    try {
      // Keep the archive open and populated so a missing row can't just mean a hidden list.
      const other = await api.sessions.create({ project })
      await api.sessions.rename(other.id, 'Pier opening hours')
      await api.sessions.setArchived(other.id, true)
      const { id } = await api.sessions.create({ project })
      const title = 'Compare ferry times'
      await api.sessions.prompt(id, { text: title })
      await expect.poll(async () => (await api.sessions.get(id)).view.resultId).toBeTruthy()
      const { archivedCount } = await api.sessions.list()
      await page.goto(`/s/${id}`)
      const rail = page.locator('aside')
      const toggle = rail.getByTestId('archived-toggle')
      const live = rail.getByTestId('session-list').getByTestId('session-row').filter({ hasText: title })
      const archive = rail.getByTestId('archived-session-list').getByTestId('session-row')
      const archived = archive.filter({ hasText: title })
      const otherRow = archive.filter({ hasText: 'Pier opening hours' })
      await expect(live).toHaveAttribute('aria-current', 'page')
      await toggle.click()
      await expect(otherRow).toBeVisible()

      const choices = await watchCommands(page)
      const patches: Array<Request> = []
      const sent = () => patches.map((request): [string, unknown] => [new URL(request.url()).pathname, request.postDataJSON()])
      const path = `/api/sessions/${id}`
      const expected = [[path, { archived: true }], [path, { archived: false }]]
      let heldStatus: number | undefined
      await page.route('**/api/sessions/*', async route => {
        const request = route.request()
        if (request.method() !== 'PATCH') {return route.continue()}
        patches.push(request)
        const body: { archived?: boolean } = request.postDataJSON()
        if (body.archived === true) {
          const response = await route.fetch()
          heldStatus = response.status()
          await release.promise
          return route.fulfill({ response })
        }
        if (fail && body.archived === false) {
          await disconnect.promise
          return route.abort('connectionfailed')
        }
        return route.continue()
      })

      const input = page.getByTestId('command-input')
      const banner = page.getByTestId('archived-banner')
      const commands = page.getByTestId('open-commands')
      await commands.click()
      await input.fill('archive')
      await page.keyboard.press('Enter')
      await expect(banner).toBeVisible()
      await page.keyboard.press('ControlOrMeta+K')
      await input.fill('restore session')
      await page.keyboard.press('Enter')
      const entered = await choices.jsonValue()
      expect(entered).toEqual([['archive', 'Archive session'], ['restore session', 'Restore session']])
      await expect(page.getByTestId('command-palette')).toHaveCount(0)
      await expect(commands).toBeFocused()
      await expect.poll(() => heldStatus).toBe(200)
      expect(sent()[0]).toEqual(expected[0])
      expect(patches[0].existingResponse()).toBeNull()
      release.resolve()

      const replies = [await outcome(patches[0])]
      let state
      try {
        expect(replies).toEqual([200])
        await expect(banner).toHaveCount(0)
        await expect.poll(sent).toEqual(expected)
        disconnect.resolve()
        replies.push(await outcome(patches[1]))
        expect(replies).toEqual([200, fail ? expect.any(String) : 200])
        const error = page.getByTestId('composer-error')
        if (fail) {
          await expect(error).toBeVisible()
          await expect(error).toHaveText(/failed to fetch/i)
          await expect(banner).toBeVisible()
          await expect(banner.getByTestId('restore-active-session')).toBeEnabled()
        } else {await expect(error).toHaveCount(0)}
      } finally {
        const { session } = await api.sessions.get(id)
        const active = await api.sessions.list({ scope: project })
        const saved = await api.sessions.list({ scope: project, archived: true })
        state = { id: session.id, archived: session.archived === true, active: active.sessions.map(row => row.id),
          archive: saved.sessions.map(row => row.id).sort(), counts: [active.archivedCount, saved.archivedCount] }
        await test.info().attach('restore', { body: JSON.stringify({ entered, heldStatus, sent: sent(), replies, state }), contentType: 'application/json' })
        await page.screenshot({ path: test.info().outputPath('rail.png') })
      }
      const count = archivedCount + Number(fail)
      expect(state).toEqual({ id, archived: fail, active: fail ? [] : [id], archive: fail ? [other.id, id].sort() : [other.id], counts: [count, count] })
      await expect(page).toHaveURL(`/s/${id}`)
      await expect(banner).toHaveCount(Number(fail))
      await expect(toggle).toHaveText(`Archived (${count})`)
      await expect(otherRow).toBeVisible()
      await expect(live).toHaveCount(fail ? 0 : 1)
      await expect(archived).toHaveCount(fail ? 1 : 0)
      const current = fail ? archived : live
      await expect(current).toBeVisible()
      await expect(current).toHaveAttribute('aria-current', 'page')
      expect(sent()).toEqual(expected)
    } finally {
      release.resolve()
      disconnect.resolve()
      await page.close()
      await api.deleteProject(project)
    }
  })
}
