import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStaticFileHandler, selectEncoding } from '../static'

const dir = mkdtempSync(join(tmpdir(), 'bangent-static-'))
mkdirSync(join(dir, 'assets'), { recursive: true })
const jsBody = `export const payload = ${JSON.stringify('bangent '.repeat(400))};
`
writeFileSync(join(dir, 'assets', 'app.js'), jsBody)
writeFileSync(join(dir, 'assets', 'font.woff2'), Buffer.alloc(4096, 0x42))
writeFileSync(join(dir, 'manifest.webmanifest'), JSON.stringify({ name: 'bangent' }))
const serve = createStaticFileHandler(dir)

/** Bun's `DecompressionStream` adds `brotli`; the DOM lib's type for it names only the zlib formats. */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, quality/no-chained-type-assertions -- The DOM types predate Bun's brotli support.
const Decompressor = DecompressionStream as unknown as new (format: 'brotli' | 'gzip') => DecompressionStream

async function decompress(bytes: Uint8Array<ArrayBuffer>, format: 'brotli' | 'gzip'): Promise<string> {
  const stream = new Decompressor(format)
  const text = new Response(stream.readable).text()
  const writer = stream.writable.getWriter()
  await writer.write(bytes)
  await writer.close()
  return text
}

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('static asset compression', () => {
  test('selects br over gzip and respects q=0', () => {
    expect(selectEncoding('gzip, deflate, br')).toBe('br')
    expect(selectEncoding('br;q=0, gzip;q=0.8')).toBe('gzip')
    expect(selectEncoding('br;q=0, gzip;q=0')).toBeUndefined()
    expect(selectEncoding(null)).toBeUndefined()
  })

  test('serves brotli and gzip for JS assets and leaves woff2 uncompressed', async () => {
    const brRes = await serve(new Request('http://localhost/assets/app.js', { headers: { 'accept-encoding': 'gzip, br' } }), '/assets/app.js')
    expect(brRes?.headers.get('content-encoding')).toBe('br')
    expect(brRes?.headers.get('vary')).toBe('accept-encoding')
    expect(brRes?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const brBytes = Buffer.from(await brRes!.arrayBuffer())
    expect(brBytes.length).toBeLessThan(jsBody.length / 4)
    expect(await decompress(brBytes, 'brotli')).toBe(jsBody)

    const gzRes = await serve(new Request('http://localhost/assets/app.js', { headers: { 'accept-encoding': 'gzip' } }), '/assets/app.js')
    expect(gzRes?.headers.get('content-encoding')).toBe('gzip')
    const gzBytes = Buffer.from(await gzRes!.arrayBuffer())
    expect(await decompress(gzBytes, 'gzip')).toBe(jsBody)

    const headRes = await serve(new Request('http://localhost/assets/app.js', { method: 'HEAD', headers: { 'accept-encoding': 'br' } }), '/assets/app.js')
    expect(headRes?.headers.get('content-encoding')).toBe('br')
    expect(headRes?.headers.get('content-length')).toBe(String(brBytes.length))
    expect((await headRes!.arrayBuffer()).byteLength).toBe(0)

    const fontRes = await serve(new Request('http://localhost/assets/font.woff2', { headers: { 'accept-encoding': 'gzip, br' } }), '/assets/font.woff2')
    expect(fontRes?.headers.get('content-encoding')).toBeNull()
    expect((await fontRes!.arrayBuffer()).byteLength).toBe(4096)
  })

  test('revalidates static files that are not hashed', async () => {
    const first = await serve(new Request('http://localhost/manifest.webmanifest'), '/manifest.webmanifest')
    expect(first?.headers.get('cache-control')).toBe('public, no-cache')
    const tag = first?.headers.get('etag')
    expect(tag).toMatch(/^W\/".+"$/)
    const second = await serve(new Request('http://localhost/manifest.webmanifest', { headers: { 'if-none-match': tag! } }), '/manifest.webmanifest')
    expect(second?.status).toBe(304)
    expect((await second!.arrayBuffer()).byteLength).toBe(0)
  })

  test('ignores traversal and non-GET requests', async () => {
    expect(await serve(new Request('http://localhost/../etc/passwd'), '/../etc/passwd')).toBeUndefined()
    expect(await serve(new Request('http://localhost/assets/app.js', { method: 'POST' }), '/assets/app.js')).toBeUndefined()
  })
})
