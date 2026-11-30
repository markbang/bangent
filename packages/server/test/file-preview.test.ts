import { expect, test } from 'bun:test'
import { paths, previewFileLimit } from '@bangent/protocol'
import { symlinkSync, truncateSync } from 'node:fs'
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
