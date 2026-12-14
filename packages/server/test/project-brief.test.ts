import { afterEach, expect, test } from 'bun:test'
import { assistantText, boot, cleanup, follow, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
afterEach(async () => {
  await server?.close()
  cleanup()
})

async function editor(id: string, command = '/brief') {
  const from = await server.snapshot(id)
  const sent = server.prompt(id, command)
  const { view } = await follow(server, id, view => view.dialogs.length > 0, { from })
  const dialog = view.dialogs[0]
  if (dialog.method !== 'editor') {throw new Error('Expected a brief editor')}
  return {
    draft: dialog.prefill,
    async answer(value?: string, confirm?: boolean) {
      const reply = value === undefined ? { cancelled: true } : { value }
      expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, reply)).status).toBe(200)
      if (confirm !== undefined) {
        const next = (await server.snapshot(id)).view.dialogs[0]
        expect(next.method).toBe('confirm')
        expect((await server.call('POST', `/api/sessions/${id}/ui/${next.id}`, { confirmed: confirm })).status).toBe(200)
      }
      expect((await sent).body).toEqual({ disposition: 'handled' })
    },
  }
}

async function chat(id: string, text: string) {
  const from = await server.snapshot(id)
  expect((await server.prompt(id, text)).status).toBe(200)
  return (await follow(server, id, settled, { from })).view
}

test('a normal chat picks up completed work across a restart without a command or an extra turn', async () => {
  const base = tempBase()
  server = await boot(base)
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const first = await server.session('Atlas')
  await chat(first, '[[echo]] 已选定杭州，下一步确认场地')
  await chat(first, '[[echo]] 好的')
  await server.close()
  server = await boot(base)
  const next = await server.session('Atlas')
  const view = await chat(next, '[[recall]]')
  expect(assistantText(view)).toContain('已选定杭州，下一步确认场地')
  expect(assistantText(view)).not.toContain('[[echo]]')
  expect(view.messages.filter(message => message.role === 'user')).toHaveLength(1)
  expect(view.dialogs).toEqual([])
  expect(assistantText(await chat(await server.session('Other'), '[[recall]]'))).not.toContain('杭州')
  await server.call('DELETE', `/api/sessions/${next}`)
  await server.call('DELETE', `/api/sessions/${first}`)
  expect(assistantText(await chat(await server.session('Atlas'), '[[recall]]'))).not.toContain('杭州')
}, 30_000)

test('a shared destination or archived source does not carry over private replies', async () => {
  server = await boot(tempBase())
  const first = await server.session()
  await chat(first, '[[echo]] private project detail')
  const shared = await server.session()
  expect((await server.call('PATCH', `/api/sessions/${shared}`, { shared: true })).status).toBe(200)
  expect(assistantText(await chat(shared, '[[recall]]'))).not.toContain('private project detail')
  expect((await server.call('PATCH', `/api/sessions/${first}`, { archived: true })).status).toBe(200)
  expect(assistantText(await chat(await server.session(), '[[recall]]'))).not.toContain('private project detail')
}, 30_000)

test('a reviewed handoff reaches only this project, outside chat history, even after restart', async () => {
  const base = tempBase()
  server = await boot(base)
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const first = await server.session('Atlas')
  await chat(first, '[[echo]] pick the port')
  const proposal = await editor(first, '/handoff')
  expect(proposal.draft).toContain('pick the port')
  await proposal.answer('Next: test port 8721')
  await server.close()
  server = await boot(base)
  const fresh = await server.session('Atlas')
  const view = await chat(fresh, '[[recall]]')
  expect(assistantText(view)).toContain('Next: test port 8721')
  expect(view.messages.filter(message => message.role === 'user')).toHaveLength(1)
  expect(assistantText(await chat(await server.session('Other'), '[[recall]]'))).not.toContain('8721')
  const stale = await editor(first)
  expect(stale.draft).toBe('Next: test port 8721')
  await (await editor(fresh)).answer('Use port 9000')
  await stale.answer('Overwrite')
  const current = await editor(first)
  expect(current.draft).toBe('Use port 9000')
  await current.answer()
  expect(assistantText(await chat(first, '[[recall]]'))).toContain('Use port 9000')
  expect((await server.call('DELETE', '/api/projects/Atlas')).status).toBe(204)
  server.pi.projects.create('Atlas')
  const empty = await editor(await server.session('Atlas'))
  expect(empty.draft).toBe('')
  await empty.answer()
}, 45_000)

test('deleting the source chat keeps the brief; clearing it requires confirmation', async () => {
  server = await boot(tempBase())
  const first = await server.session()
  await (await editor(first)).answer('Keep this decision')
  expect((await server.call('DELETE', `/api/sessions/${first}`)).status).toBe(200)
  const next = await server.session()
  const brief = await editor(next)
  expect(brief.draft).toBe('Keep this decision')
  await brief.answer('', false)
  const kept = await editor(next)
  expect(kept.draft).toBe('Keep this decision')
  await kept.answer('', true)
  expect(assistantText(await chat(next, '[[recall]]'))).not.toContain('Keep this decision')
}, 30_000)
