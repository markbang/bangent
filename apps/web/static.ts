import { extname, join, normalize, sep } from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'

const compressibleExtensions = new Set(['.js', '.mjs', '.css', '.svg', '.json', '.txt', '.html', '.xml', '.wasm', '.webmanifest'])
const minCompressBytes = 1024

type Encoding = 'br' | 'gzip'
type CachedAsset = { contentType: string; raw: Uint8Array<ArrayBuffer>; br?: Uint8Array<ArrayBuffer>; gzip?: Uint8Array<ArrayBuffer> }

/** Picks `br` over `gzip` from `Accept-Encoding`, skipping encodings explicitly disabled with `;q=0`. */
export function selectEncoding(header: string | null): Encoding | undefined {
  if (!header) {return undefined}
  const quality = new Map<string, number>()
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';')
    if (!rawName) {continue}
    let q = 1
    for (const param of params) {
      const [k, v] = param.trim().split('=')
      if (k === 'q' && v !== undefined) {
        const parsed = Number(v)
        if (Number.isFinite(parsed)) {q = parsed}
      }
    }
    quality.set(rawName, q)
  }
  if ((quality.get('br') ?? 0) > 0) {return 'br'}
  if ((quality.get('gzip') ?? 0) > 0) {return 'gzip'}
  return undefined
}

/** Whether an `If-None-Match` header names `tag`, or any representation with `*`. */
const ifNoneMatch = (header: string | null, tag: string) =>
  header?.split(',').some((part) => part.trim() === tag || part.trim() === '*') ?? false

/**
 * Serves built client files from `clientDir`. Compressible text/JS/CSS assets are cached in memory and encoded once as
 * Brotli or Gzip on demand; `/api` and SSE streams never pass through here.
 */
export function createStaticFileHandler(clientDir: string) {
  const cache = new Map<string, CachedAsset>()

  return async function staticFile(request: Request, pathname: string): Promise<Response | undefined> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {return undefined}
    if (pathname === '/' || pathname.endsWith('/')) {return undefined}
    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      return undefined
    }
    const path = normalize(join(clientDir, decoded))
    if (!path.startsWith(clientDir + sep)) {return undefined}
    const file = Bun.file(path)
    if (!(await file.exists())) {return undefined}

    const ext = extname(path).toLowerCase()
    const headers = new Headers()
    const immutable = pathname.startsWith('/assets/')
    // Bun marks an application/manifest+json file as a download; browsers must load it as the manifest instead.
    if (ext === '.webmanifest') {headers.set('content-disposition', 'inline')}
    if (immutable) {
      headers.set('cache-control', 'public, max-age=31536000, immutable')
    } else {
      headers.set('cache-control', 'public, no-cache')
      const tag = `W/"${file.lastModified.toString(16)}-${file.size.toString(16)}"`
      headers.set('etag', tag)
      if (ifNoneMatch(request.headers.get('if-none-match'), tag)) {
        if (compressibleExtensions.has(ext) && file.size >= minCompressBytes) {headers.set('vary', 'accept-encoding')}
        return new Response(null, { status: 304, headers })
      }
    }

    if (!compressibleExtensions.has(ext) || file.size < minCompressBytes) {
      if (request.method === 'HEAD') {
        headers.set('content-type', file.type)
        headers.set('content-length', String(file.size))
        return new Response(null, { headers })
      }
      return new Response(file, { headers })
    }

    let entry = cache.get(path)
    if (!entry) {
      entry = { contentType: file.type, raw: new Uint8Array(await file.arrayBuffer()) }
      cache.set(path, entry)
    }

    headers.set('content-type', entry.contentType)
    headers.set('vary', 'accept-encoding')

    const encoding = selectEncoding(request.headers.get('accept-encoding'))
    let body: Uint8Array<ArrayBuffer> = entry.raw
    if (encoding === 'br') {
      entry.br ??= Uint8Array.from(brotliCompressSync(entry.raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }))
      if (entry.br.byteLength < entry.raw.byteLength) {
        body = entry.br
        headers.set('content-encoding', 'br')
      }
    } else if (encoding === 'gzip') {
      entry.gzip ??= Uint8Array.from(gzipSync(entry.raw, { level: 6 }))
      if (entry.gzip.byteLength < entry.raw.byteLength) {
        body = entry.gzip
        headers.set('content-encoding', 'gzip')
      }
    }

    headers.set('content-length', String(body.byteLength))
    return new Response(request.method === 'HEAD' ? null : body, { headers })
  }
}
