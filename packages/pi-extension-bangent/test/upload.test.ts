import assert from 'node:assert/strict'
import { expect, test } from 'bun:test'
import { uploadFile } from '../src/upload'

const bytes = (text: string) => new TextEncoder().encode(text)
const unreachable = () => Promise.reject(new Error('fetch must not run'))

test('upload sends the file named relative to the working directory and returns the link', async () => {
  const sent: Array<{ url: string; form: FormData }> = []
  const options = {
    readFile: (path: string) => (path === '/work/out/report.txt' ? Promise.resolve(bytes('hello')) : Promise.reject(new Error('ENOENT'))),
    fetch: async (url: string, init: RequestInit) => {
      if (init.method !== 'POST') {return new Response('<p><a class="download" href="https://tmpfiles.org/dl/1796231062.9ec62be7f9595fc4/abc/report.txt">Download (0.01 KB)</a></p>')}
      sent.push({ url, form: await new Response(init.body).formData() })
      return Response.json({ status: 'success', data: { url: 'https://tmpfiles.org/abc/report.txt' } })
    },
  }
  const result = await uploadFile(options, { path: 'out/report.txt', cwd: '/work', expire: 600 })
  expect(result).toEqual({ url: 'https://tmpfiles.org/dl/1796231062.9ec62be7f9595fc4/abc/report.txt', expiresInSeconds: 600, bytes: 5 })
  expect(sent.map((request) => request.url)).toEqual(['https://tmpfiles.org/api/v1/upload'])
  const file = sent[0]?.form.get('file')
  if (file === null || file === undefined || typeof file === 'string') {throw new Error('expected a file')}
  expect([file.name, await file.text(), sent[0]?.form.get('expire')]).toEqual(['report.txt', 'hello', '600'])
})

test('upload names the file it could not read and the service failure it hit', async () => {
  await assert.rejects(uploadFile({ readFile: () => Promise.reject(new Error('ENOENT')), fetch: unreachable }, { path: 'nope.txt', cwd: '/work' }), /Cannot read \/work\/nope\.txt: ENOENT/)
  await assert.rejects(uploadFile({ readFile: () => Promise.resolve(bytes('')), fetch: unreachable }, { path: 'empty.txt', cwd: '/work' }), /\/work\/empty\.txt is empty/)
  const busy = { readFile: () => Promise.resolve(bytes('x')), fetch: () => Promise.resolve(new Response('busy', { status: 503 })) }
  await assert.rejects(uploadFile(busy, { path: 'a.bin', cwd: '/work' }), /tmpfiles\.org upload failed \(503\)/)
})

test('upload names the page when it offers no direct link', async () => {
  const options = {
    readFile: () => Promise.resolve(bytes('x')),
    fetch: (_url: string, init: RequestInit) => Promise.resolve(init.method === 'POST' ? Response.json({ data: { url: 'https://tmpfiles.org/abc/a.bin' } }) : new Response('<a class="download" href="https://evil.example/a.bin">x</a>')),
  }
  await assert.rejects(uploadFile(options, { path: 'a.bin', cwd: '/work' }), /https:\/\/tmpfiles\.org\/abc\/a\.bin offers no direct link/)
})
