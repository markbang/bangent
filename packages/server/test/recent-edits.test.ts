import { afterEach, expect, test } from 'bun:test'
import { createClient } from '@bangent/sdk'
import { join } from 'node:path'
import { boot, cleanup, follow, projectsOf, put, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

afterEach(cleanup)

const client = (server: Booted) => createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) }).sessions

async function turn(server: Booted, id: string, text: string) {
  const from = await server.snapshot(id)
  await server.prompt(id, text)
  await follow(server, id, settled, { from })
}

test('recent edits reopen the current project file across chats and restarts, respecting both chats’ visibility', async () => {
  const base = tempBase()
  const root = projectsOf(base)
  put(join(root, 'demo/notes.md'), 'untouched')
  put(join(root, 'other/out/计划.md'), 'different project')
  const before = await boot(base)
  let source: string
  try {
    source = await before.session('demo')
    await turn(before, source, '[[write: out/计划.md|hello]]')
    await turn(before, source, '[[read: notes.md]]')
    await turn(before, source, '[[edit: notes.md|missing|not applied]]')
    await client(before).rename(source, 'Plan')
  } finally {await before.close()}
  const server = await boot(base)
  try {
    const api = client(server)
    const id = await server.session('demo')
    const recent = async () => (await api.rootDirectory(id)).recent
    const plan = [{ path: 'out/计划.md', sessionId: source, title: 'Plan' }]
    expect(await recent()).toEqual(plan)
    expect(await (await api.preview(id, plan[0].path)).text()).toBe('hello')
    expect((await api.rootDirectory(await server.session('other'))).recent).toEqual([])
    expect(await api.directory(id, 'out')).toEqual([{ kind: 'file', name: '计划.md' }])
    await api.setShared(source, true)
    expect(await recent()).toEqual([])
    await api.setShared(source, false)
    await api.setArchived(source, true)
    expect(await recent()).toEqual([])
    await api.setArchived(source, false)
    expect(await recent()).toEqual(plan)
    await api.delete(source)
    expect(await recent()).toEqual([])
  } finally {await server.close()}
})

test('a clone only takes credit for its own edits, not the tool calls it inherited', async () => {
  const server = await boot(tempBase())
  try {
    const api = client(server)
    const source = await server.session()
    await turn(server, source, '[[write: report.md|first]]')
    const copy = await api.clone(source)
    const recent = async () => (await api.rootDirectory(copy.id)).recent
    expect((await recent())?.[0]?.sessionId).toBe(source)
    await api.setArchived(source, true)
    expect(await recent()).toEqual([])
    await turn(server, copy.id, '[[edit: report.md|first|second]]')
    expect((await recent())?.[0]?.sessionId).toBe(copy.id)
  } finally {await server.close()}
})

test('newest successful edit wins per path; missing files and hidden paths drop out', async () => {
  const base = tempBase()
  const server = await boot(base)
  try {
    const api = client(server)
    const source = await server.session()
    await turn(server, source, '[[write: index.html|first]]')
    const id = await server.session()
    await turn(server, id, '[[write: page.html|page]]')
    await turn(server, id, '[[edit: index.html|first|second]]')
    await turn(server, id, '[[write: .hidden|hidden]]')
    await api.rename(id, 'Polish')
    const recent = async () => (await api.rootDirectory(id)).recent
    expect(await recent()).toEqual(['index.html', 'page.html'].map(path => ({ path, sessionId: id, title: 'Polish' })))
    const project = (await api.get(id)).session.project
    await Bun.file(join(projectsOf(base), project, 'index.html')).delete()
    expect(await recent()).toEqual([{ path: 'page.html', sessionId: id, title: 'Polish' }])
    await api.setShared(id, true)
    expect(await recent()).toEqual([])
  } finally {await server.close()}
})
