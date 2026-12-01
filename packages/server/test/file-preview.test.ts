import { expect, test } from 'bun:test'
import { paths, previewFileLimit, previewTextLimit } from '@bangent/protocol'
import { symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, projectsOf, put, tempBase } from './helpers'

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
