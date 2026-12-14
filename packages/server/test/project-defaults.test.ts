import type { JsonObject } from '@bangent/protocol'
import { afterEach, expect, test } from 'bun:test'
import { assistantText, boot, cleanup, follow, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
afterEach(async () => {
  await server?.close()
  cleanup()
})

const add = { action: 'add', text: '周报先写风险', language: 'zh' }
const replacement = '周报先写进度'

async function propose(id: string, input: JsonObject) {
  const from = await server.snapshot(id)
  expect((await server.prompt(id, `[[project_default: ${JSON.stringify(input)}]]`)).status).toBe(200)
  const { view } = await follow(server, id, (view, record) => !!view.dialogs.length || settled(view, record), { from })
  const dialog = view.dialogs[0]
  expect(dialog?.method).toBe('confirm')
  return async (confirmed: boolean) => {
    expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, { confirmed })).status).toBe(200)
    const result = (await follow(server, id, settled, { from })).view
    return assistantText({ ...result, messages: result.messages.slice(from.view.messages.length) })
  }
}

async function change(id: string, input: JsonObject, confirmed = true) {
  const answer = await propose(id, input)
  const receipt = await answer(confirmed)
  if (confirmed) {
    expect(receipt).toContain(input.action === 'remove' ? 'Removed' : 'Saved')
    expect(receipt).not.toContain(add.text)
    expect(receipt).not.toContain(replacement)
  }
}

async function recall(project = 'Atlas', shared = false) {
  const id = await server.session(project)
  if (shared) {expect((await server.call('PATCH', `/api/sessions/${id}`, { shared })).status).toBe(200)}
  const from = await server.snapshot(id)
  expect((await server.prompt(id, '[[recall]]')).status).toBe(200)
  const { view } = await follow(server, id, settled, { from })
  expect(view.messages.filter(message => message.role === 'user')).toHaveLength(1)
  // Keep the fake model's echo out of subsequent project excerpts.
  expect((await server.call('DELETE', `/api/sessions/${id}`)).status).toBe(200)
  return assistantText(view)
}

test('only confirmed defaults survive restart and reach private chats until the project is deleted', async () => {
  const base = tempBase()
  server = await boot(base)
  server.pi.projects.create('Atlas')
  const source = await server.session('Atlas')
  await change(source, add, false)
  expect(await recall()).not.toContain(add.text)
  await change(source, add)
  await server.close()
  server = await boot(base, { env: { BANGENT_MEMORY_IDLE_MS: '0' } })
  server.pi.projects.create('Other')
  expect(await recall()).toContain(add.text)
  expect(await recall('Other')).not.toContain(add.text)
  expect(await recall('Atlas', true)).not.toContain(add.text)
  expect((await server.call('DELETE', '/api/projects/Atlas')).status).toBe(204)
  server.pi.projects.create('Atlas')
  expect(await recall()).not.toContain(add.text)
}, 30_000)

test('a confirmed project default can be replaced and removed by its recalled id', async () => {
  server = await boot(tempBase())
  server.pi.projects.create('Atlas')
  const source = await server.session('Atlas')
  await change(source, add)
  const defaults = /Confirmed project defaults: (\[.*?\])/.exec(await recall())
  expect(defaults).not.toBeNull()
  const entries = JSON.parse(defaults![1])
  expect(entries).toEqual([{ id: expect.stringMatching(/^[\da-f-]{36}$/i), text: add.text }])
  const [{ id }] = entries
  const stale = await propose(await server.session('Atlas'), { action: 'remove', id })
  await change(source, { action: 'replace', id, text: replacement })
  expect(await stale(true)).toContain('defaults changed')
  const updated = await recall()
  expect(updated).toContain(replacement)
  expect(updated).not.toContain(add.text)
  const updatedDefaults = /Confirmed project defaults: (\[.*?\])/.exec(updated)
  expect(updatedDefaults).not.toBeNull()
  const [{ id: updatedId }] = JSON.parse(updatedDefaults![1])
  expect(updatedId).toMatch(/^[\da-f-]{36}$/i)
  expect(updatedId).not.toBe(id)
  await change(source, { action: 'remove', id: updatedId })
  expect(await recall()).not.toContain(replacement)
}, 30_000)
