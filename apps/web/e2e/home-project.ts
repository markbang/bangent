import type { Client } from '@bangent/sdk'
import { expect, test as base } from '@playwright/test'
import { e2eWorkspace } from './owner'
import { ownerClient } from './owner-client'

const fair = '周末书展'
export const exhibition = '000 展览'

// These two names are reserved in the single-worker fake workspace. A killed worker cannot run teardown.
async function reset(api: Client) {
  const { root, projects } = await api.projects()
  expect(root).toBe(e2eWorkspace)
  for (const { id } of projects) {
    if (id !== fair && id !== exhibition) {continue}
    const page = await api.sessions.list({ scope: id })
    expect(page.nextCursor).toBeNull()
    for (const row of page.sessions) {
      expect(row.project).toBe(id)
      // Setup can stop after prompt acceptance but before Pi asks for confirmation.
      await expect.poll(async () => {
        const { view } = await api.sessions.get(row.id)
        return !view.running || view.dialogs.length > 0
      }).toBe(true)
      const [pending] = (await api.sessions.get(row.id)).view.dialogs
      if (pending) {await api.sessions.answer(row.id, pending.id, { confirmed: false })}
      await expect.poll(async () => (await api.sessions.get(row.id)).view.running).toBe(false)
    }
    await api.deleteProject(id)
  }
}

export const test = base.extend<{ bookFair: { api: Client; project: string } }>({
  bookFair: async ({ context, baseURL }, run) => {
    if (!baseURL) {throw new Error('Missing E2E server URL')}
    const api = await ownerClient(context, baseURL)
    await expect.poll(async () => (await api.settings.diagnostics()).model.provider).toBe('fake')
    await reset(api)
    try {
      const { id: project } = await api.createProject({ name: fair })
      await run({ api, project })
    } finally {
      await reset(api)
    }
  },
})
