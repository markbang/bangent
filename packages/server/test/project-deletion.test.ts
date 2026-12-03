import { afterAll, expect, spyOn, test } from 'bun:test'
import { paths } from '@bangent/protocol'
import { createClient } from '@bangent/sdk'
import { copyFileSync, existsSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, follow, put, settled, tempBase } from './helpers'

afterAll(cleanup)

test('deleteProject removes the project, archived chats, Pi history, attachments and unfinished uploads', async () => {
  const s = await boot(tempBase())
  try {
    const api = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => s.app.fetch(new Request(input, init)) })
    const project = await api.createProject({ name: 'delete me' })
    const keep = await api.createProject({ name: 'keep' })
    const other = await s.session(keep.id)
    s.store.forOwner(s.ownerId).prompted(other, 'keep me')
    put(join(keep.path, 'safe'), 'keep')
    symlinkSync(keep.path, join(project.path, 'link'))
    put(join(project.path, '.git', 'config'), 'test')
    const id = await s.session(project.id)
    const archived = await s.session(project.id)
    await s.call('PATCH', paths.session(archived), { archived: true })
    await s.prompt(id, 'hello')
    await follow(s, id, settled)
    const file = s.store.forOwner(s.ownerId).get(id)!.piSessionFile!
    const orphan = file.replace(/\.jsonl$/, '-orphan.jsonl')
    copyFileSync(file, orphan)
    const attachment = await api.attachments.begin(id, { filename: 'empty', mediaType: 'text/plain', size: 0 })
    const part = await api.attachments.begin(id, { filename: 'part', mediaType: 'text/plain', size: 10 })
    await api.attachments.append(id, part.upload.id, new Uint8Array([1]), 0)
    const dir = join(s.base, 'data', 'attachments', id)
    for (const path of [file, join(dir, attachment.upload.id), join(dir, '.uploads', `${part.upload.id}.part`)]) {expect(existsSync(path)).toBe(true)}
    await api.deleteProject(project.id)
    for (const path of [file, orphan, dir, project.path]) {expect(existsSync(path)).toBe(false)}
    expect(existsSync(join(keep.path, 'safe'))).toBe(true)
    expect((await api.sessions.list()).sessions.map(row => row.id)).toEqual([other])
    expect((await api.projects()).projects.map(row => row.id)).toEqual([keep.id])
    expect((await s.request('GET', paths.session(id))).status).toBe(404)
  } finally { await s.close() }
}, 30_000)

test('project deletion refuses protected paths, traversal, foreign sessions, anonymous callers and running work', async () => {
  const s = await boot(tempBase())
  try {
    const { projects } = s.pi
    projects.create('platform')
    const target = projects.create('target')
    symlinkSync(target.path, join(projects.root, 'alias'))
    const id = await s.session(target.id)
    for (const invalid of ['platform', '../target', 'nested/../target', 'alias', '.hidden', '.']) {
      expect((await s.request('DELETE', paths.project(invalid))).ok).toBe(false)
    }
    const url = paths.project(target.id)
    expect((await s.api.fetch(new Request(`http://localhost${url}`, { method: 'DELETE' }))).ok).toBe(false)
    const foreign = s.store.forOwner('other')
    const row = foreign.create({ cwd: target.path })
    expect((await s.request('DELETE', url)).status).toBe(403)
    foreign.delete(row.id)
    await s.call('POST', paths.bash(id), { command: 'sleep 5' })
    expect((await s.request('DELETE', url)).status).toBe(409)
    expect(s.store.forOwner(s.ownerId).get(id)).toBeDefined()
    expect(existsSync(target.path)).toBe(true)
    await s.call('POST', paths.abort(id))
  } finally { await s.close() }
}, 30_000)

test('deletion excludes concurrent creates, moves, session operations and duplicate deletes', async () => {
  const s = await boot(tempBase())
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  try {
    const project = s.pi.projects.create('target')
    const id = await s.session(project.id)
    const other = await s.session(s.pi.projects.create('keep').id)
    const original = s.pi.hosts.stop.bind(s.pi.hosts)
    const stop = spyOn(s.pi.hosts, 'stop').mockImplementation(async id => { entered.resolve(); await release.promise; await original(id) })
    const deletion = s.request('DELETE', paths.project(project.id))
    await entered.promise
    try {
      for (const response of await Promise.all([
        s.request('POST', paths.sessions, { project: project.id }), s.request('PATCH', paths.session(other), { project: project.id }),
        s.request('GET', paths.session(id)), s.request('DELETE', paths.project(project.id)),
      ])) {expect(response.status).toBe(409)}
    } finally { release.resolve(); await deletion; stop.mockRestore() }
    expect((await deletion).status).toBe(204)
  } finally { release.resolve(); await s.close() }
}, 30_000)
