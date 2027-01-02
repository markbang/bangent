import { expect, test } from 'bun:test'
import { createClient } from '@bangent/sdk'
import { paths, previewFileLimit, previewTextLimit } from '@bangent/protocol'
import { symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, projectsOf, put, tempBase } from './helpers'

test('the owner can browse one project before creating a chat, without starting Pi or changing files', async () => {
  const base = tempBase()
  const root = projectsOf(base)
  const project = '展会 计划'
  const path = '交付/周报.md'
  const report = join(root, project, path)
  put(report, '进度：已联调。')
  put(join(root, 'other', path), 'Another report')
  const server = await boot(base)
  const api = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
  try {
    expect(await api.projectFiles.rootDirectory(project)).toEqual({ entries: [{ name: '交付', kind: 'folder' }] })
    expect(await api.projectFiles.directory(project, '交付')).toEqual([{ name: '周报.md', kind: 'file' }])
    expect(await api.projectFiles.files(project, '周报')).toEqual([path])
    expect(await (await api.projectFiles.preview(project, path)).text()).toBe('进度：已联调。')
    const address = paths.projectPreview(project, path)
    const response = await server.request('GET', address)
    expect(response.headers.get('content-disposition')).toBe('attachment')
    expect(response.headers.get('content-security-policy')).toContain('sandbox')
    expect(response.headers.get('cache-control')).toContain('no-store')
    for (const endpoint of [address, `${paths.projectFiles(project)}?dir=`]) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        expect((await server.request(method, endpoint)).status).toBe(404)
      }
    }
    expect(await Bun.file(report).text()).toBe('进度：已联调。')
    expect(server.store.forOwner(server.ownerId).list()).toEqual([])
    expect(server.pi.hosts.running).toEqual([])
    expect(server.store.runsInFlight()).toEqual([])
  } finally { await server.close(); cleanup() }
})

test('development dot paths are browsable, searchable and previewable without exposing private siblings', async () => {
  const base = tempBase()
  const root = join(projectsOf(base), 'Home')
  const visible = ['.github/workflows/ci.yml', '.gitignore', '.dockerignore', '.pi/agent/AGENTS.md', '.pi/agent/skills/build/SKILL.md',
    '.agents/skills/review/SKILL.md', '.claude/commands/test.md', '.vscode/settings.json', 'packages/app/.pi/prompts/test.md']
  const hidden = ['.env', '.env.local', '.git/config', '.ssh/id_ed25519', '.hidden/note.txt', '.pi/agent/auth.json',
    '.pi/agent/models.json', '.pi/agent/web-search.json', '.pi/agent/sessions/chat.jsonl', '.agents/skills/review/.env',
    '.github/workflows/credentials.json', '.github/keys/id_rsa', '.agents/skills/review/private.pem', '.claude/.credentials.json',
    '.claude/projects/local/chat.jsonl', '.claude/settings.local.json', 'packages/app/.gitignore/no.txt', 'packages/app/.github']
  for (const path of [...visible, ...hidden]) {put(join(root, path), path)}
  const server = await boot(base)
  try {
    const api = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
    const id = await server.session('Home')
    const names = (await api.projectFiles.rootDirectory('Home')).entries.map(entry => entry.name)
    expect(names.sort()).toEqual(['.agents', '.claude', '.dockerignore', '.github', '.gitignore', '.pi', '.vscode', 'packages'])
    expect(await api.sessions.directory(id, '.github/workflows')).toEqual([{ name: 'ci.yml', kind: 'file' }])
    expect((await api.projectFiles.directory('Home', '.pi/agent')).map(entry => entry.name)).toEqual(['skills', 'AGENTS.md'])
    expect((await api.sessions.files(id, 'SKILL.md')).sort()).toEqual(['.agents/skills/review/SKILL.md', '.pi/agent/skills/build/SKILL.md'])
    expect((await api.projectFiles.files('Home', '')).sort()).toEqual([...visible].sort())
    expect(await api.sessions.checkFiles(id, [...visible, ...hidden])).toEqual(visible)
    for (const path of visible) {expect(await (await api.projectFiles.preview('Home', path)).text()).toBe(path)}
    for (const path of [...hidden, '.pi/agent/../agent/AGENTS.md', '.github//workflows/ci.yml', '.pi/./agent/AGENTS.md']) {
      expect((await server.request('GET', paths.preview(id, path))).status).toBe(404)
    }
    expect((await server.request('GET', `${paths.files(id)}?dir=.pi/agent/sessions`)).status).toBe(400)
  } finally { await server.close(); cleanup() }
})

test('project files require the owner, not a shared chat or a session identity, and stay inside the selected project', async () => {
  const base = tempBase()
  const root = projectsOf(base)
  put(join(root, 'app/draft.md'), 'Private draft')
  put(join(root, 'other/report.md'), 'Other report')
  put(join(root, 'app/.hidden/report.md'), 'Hidden report')
  put(join(root, 'app/large.txt'), '')
  truncateSync(join(root, 'app/large.txt'), previewTextLimit + 1)
  put(join(root, 'app/data.bin'), 'binary\0file')
  symlinkSync(join(root, 'other'), join(root, 'app/linked'))
  symlinkSync(join(root, 'other'), join(root, 'alias'))
  const server = await boot(base)
  try {
    const selected = 'app'
    const shared = await server.session(selected)
    await server.call('PATCH', paths.session(shared), { shared: true })
    expect((await server.api.request(paths.sharedSession(shared))).status).toBe(200)
    const files = paths.projectFiles(selected)
    const preview = (path: string) => paths.projectPreview(selected, path)
    const access = server.pi.platformAccess!
    for (const endpoint of [`${files}?dir=`, `${files}?q=draft`, preview('draft.md')]) {
      expect((await server.api.request(endpoint)).status).toBe(401)
      expect((await server.api.request(endpoint, { headers: { authorization: `Bearer ${access.sessionKey(shared)}` } })).status).toBe(401)
      expect((await server.request('GET', `${endpoint}&sessionId=${shared}`)).status).toBe(400)
    }
    for (const path of ['../other/report.md', '/other/report.md', 'linked/report.md', '.hidden/report.md', 'report.md']) {
      expect((await server.request('GET', preview(path))).status).toBe(404)
    }
    for (const query of ['dir=../other', 'dir=linked', 'q=../other', 'dir=&recent=1']) {
      expect((await server.request('GET', `${files}?${query}`)).status).toBe(400)
    }
    expect((await server.request('GET', preview('large.txt'))).status).toBe(413)
    expect((await server.request('GET', preview('data.bin'))).status).toBe(415)
    for (const project of ['alias', 'missing', '../other', '.hidden']) {
      expect((await server.request('GET', `${paths.projectFiles(project)}?dir=`)).status).toBe(404)
      expect((await server.request('GET', paths.projectPreview(project, 'report.md'))).status).toBe(404)
    }
    server.store.forOwner('another-account').create({ cwd: join(root, 'other') })
    for (const endpoint of [`${paths.projectFiles('other')}?dir=`, `${paths.projectFiles('other')}?q=report`, paths.projectPreview('other', 'report.md')]) {
      expect((await server.request('GET', endpoint)).status).toBe(403)
    }
    expect(server.pi.hosts.get(shared)).toBeUndefined()
  } finally { await server.close(); cleanup() }
})

test('only an owner can download a bounded static file from the selected project', async () => {
  const base = tempBase()
  const root = projectsOf(base)
  put(join(root, 'app/demo/你好.html'), '<h1>Hello</h1>')
  put(join(root, 'other/picture.png'), 'other project')
  const server = await boot(base)
  try {
    const id = await server.session('app')
    const file = (path: string) => paths.preview(id, path)
    const address = file('demo/你好.html')
    expect((await server.api.fetch(new Request(`http://localhost${address}`))).status).toBe(401)
    const response = await server.request('GET', address)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe('attachment')
    expect(response.headers.get('content-security-policy')).toContain('sandbox')
    expect(await response.text()).toBe('<h1>Hello</h1>')
    symlinkSync(join(root, 'other'), join(root, 'app/linked'))
    for (const path of ['linked/picture.png', '../other/picture.png', '/other/picture.png', '.git/key.png', 'models.json', 'no.png']) {
      expect((await server.request('GET', file(path))).status).toBe(404)
    }
    put(join(root, 'app/big.png'), '')
    truncateSync(join(root, 'app/big.png'), previewFileLimit + 1)
    expect((await server.request('GET', file('big.png'))).status).toBe(413)
  } finally { await server.close(); cleanup() }
})

test('any text file opens as plain text; binary files and large text do not, and Pi\'s own files are ordinary', async () => {
  const base = tempBase()
  const root = projectsOf(base)
  put(join(root, 'app/src/main.ts'), 'export const answer = 42\n')
  put(join(root, 'app/Makefile'), 'all:\n')
  writeFileSync(join(root, 'app/blob.bin'), new Uint8Array([1, 0, 2]))
  put(join(root, 'app/huge.log'), '')
  truncateSync(join(root, 'app/huge.log'), previewTextLimit + 1)
  const agentDir = join(root, 'platform')
  put(join(agentDir, 'models.json'), '{"providers":{"x":{"apiKey":"secret"}}}')
  const server = await boot(base, { agentDir })
  try {
    const id = await server.session('app')
    const response = await server.request('GET', paths.preview(id, 'src/main.ts'))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(await response.text()).toBe('export const answer = 42\n')
    expect((await server.request('GET', paths.preview(id, 'Makefile'))).status).toBe(200)
    expect((await server.request('GET', paths.preview(id, 'blob.bin'))).status).toBe(415)
    expect((await server.request('GET', paths.preview(id, 'huge.log'))).status).toBe(413)

    const platform = await server.session('platform')
    const models = await server.request('GET', paths.preview(platform, 'models.json'))
    expect(models.status).toBe(200)
    expect(await models.text()).toBe('{"providers":{"x":{"apiKey":"secret"}}}')
  } finally { await server.close(); cleanup() }
})

test('a file check answers which mentioned paths the viewer can open', async () => {
  const base = tempBase()
  const root = projectsOf(base)
  put(join(root, 'app/README.md'), '# app')
  put(join(root, 'app/src/main.ts'), '')
  put(join(root, 'other/secret.txt'), '')
  const server = await boot(base)
  try {
    const id = await server.session('app')
    symlinkSync(join(root, 'other'), join(root, 'app/linked'))
    const asked = ['src/main.ts', 'missing.ts', 'src', 'README.md', '../other/secret.txt', 'linked/secret.txt', '.env']
    expect((await server.call('POST', paths.fileCheck(id), { paths: asked })).body).toEqual({ files: ['src/main.ts', 'README.md'] })
    expect((await server.call('POST', paths.fileCheck(id), { paths: 'README.md' })).status).toBe(400)
  } finally { await server.close(); cleanup() }
})
