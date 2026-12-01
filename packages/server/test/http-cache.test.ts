import { afterAll, expect, test } from 'bun:test'
import { paths } from '@bangent/protocol'
import { boot, cleanup, tempBase } from './helpers'

afterAll(cleanup)

/** A read-only answer names a validator, and a client that still holds it gets 304 and no body. */
async function revalidates(server: Awaited<ReturnType<typeof boot>>, path: string) {
  const first = await server.request('GET', path)
  expect(first.status).toBe(200)
  const tag = first.headers.get('etag')
  expect(tag).not.toBeNull()
  const second = await server.request('GET', path, undefined, { 'if-none-match': tag! })
  expect(second.status).toBe(304)
  expect(await second.text()).toBe('')
}

test('read-only answers carry a validator and answer 304 through the proxy', async () => {
  const server = await boot(tempBase())
  try {
    const id = await server.session()
    for (const path of [paths.config, paths.settings, paths.projects, paths.sessions, paths.models(id), paths.commands(id), paths.files(id)]) {
      await revalidates(server, path)
    }
  } finally {
    await server.close()
  }
})

test('a compressed answer revalidates against the weak tag the compressor added', async () => {
  const server = await boot(tempBase())
  try {
    const first = await server.request('GET', paths.config, undefined, { 'accept-encoding': 'gzip' })
    expect(first.status).toBe(200)
    expect(first.headers.get('content-encoding')).toBe('gzip')
    const tag = first.headers.get('etag')
    expect(tag?.startsWith('W/')).toBe(true)
    const second = await server.request('GET', paths.config, undefined, { 'accept-encoding': 'gzip', 'if-none-match': tag! })
    expect(second.status).toBe(304)
  } finally {
    await server.close()
  }
})
