import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { isArrayBuffer, isUint8Array } from 'node:util/types'
import { AttachmentUploadError, oversizeMessage, uploadAttachment } from '../src/chat/attachments-client'

/**
 * The three upload routes as an in-memory server: a part buffer per upload id, chunked appends at the server's offset, and a
 * completion that answers an attachment. `interfere` runs before each answer, so a test can drop a reply or refuse one.
 */
type Interference = (request: { method: string; at?: string; body?: Uint8Array }) => Response | undefined

const origin = 'http://localhost'
const base = '/api/sessions/s1/attachments/uploads'
type FakeUpload = { id: string; size: number; bytes: Uint8Array; offset: number; complete: boolean }
const uploads = new Map<string, FakeUpload>()
const log: Array<{ method: string; path: string; at?: string; bytes: number }> = []
let interfere: Interference = () => undefined
let nextId = 0

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A request body as bytes: JSON arrives as a string, a chunk as a `Uint8Array`. */
const sendBody = (body: RequestInit['body']): Uint8Array | undefined => {
  if (body === undefined || body === null) {return undefined}
  if (typeof body === 'string') {return new TextEncoder().encode(body)}
  if (isUint8Array(body)) {return body}
  if (isArrayBuffer(body)) {return new Uint8Array(body)}
  throw new Error('Expected JSON or upload bytes')
}

const reference = (id: string, size: number) => ({ id, filename: 'shot.png', mediaType: 'image/png', size, url: `/api/sessions/s1/attachments/${id}` })

const uploadView = (upload: FakeUpload) => ({ id: upload.id, filename: 'shot.png', mediaType: 'image/png', size: upload.size, offset: upload.offset })

async function fakeServer(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const path = String(input).replace(origin, '')
  const method = (init.method ?? 'GET').toUpperCase()
  const body = sendBody(init.body)
  const at = new Headers(init.headers ?? {}).get('upload-offset') ?? undefined
  log.push({ method, path, bytes: body?.byteLength ?? 0, ...(at !== undefined && { at }) })
  const interfered = interfere({ method, ...(at !== undefined && { at }), ...(body && { body }) })
  if (interfered) {return interfered}

  if (path === base && method === 'POST') {
    const payload: unknown = JSON.parse(new TextDecoder().decode(body))
    if (!payload || typeof payload !== 'object' || !('size' in payload) || typeof payload.size !== 'number') {
      return json(400, { error: { code: 'invalid-attachment', message: 'Expected a numeric upload size.' } })
    }
    const { size } = payload
    const upload: FakeUpload = { id: `00000000-0000-4000-8000-00000000000${++nextId}`, size, bytes: new Uint8Array(size), offset: 0, complete: size === 0 }
    uploads.set(upload.id, upload)
    return json(201, { upload: uploadView(upload), ...(upload.complete && { attachment: reference(upload.id, size) }) })
  }
  const match = new RegExp(`^${base}/([^/]+)$`).exec(path)
  const upload = match ? uploads.get(match[1]) : undefined
  if (!upload) {return json(404, { error: { code: 'attachment-not-found', message: 'No such upload.' } })}
  if (method === 'GET') {
    return upload.complete
      ? json(404, { error: { code: 'attachment-not-found', message: 'No such upload.' } })
      : json(200, { upload: uploadView(upload) })
  }
  if (method === 'DELETE') {return json(200, { ok: true })}
  if (method !== 'PATCH') {return json(404, { error: { code: 'not-found', message: `${method} ${path}` } })}
  if (!body || body.byteLength === 0) {return json(400, { error: { code: 'invalid-attachment', message: 'Body must be the next bytes of the file.' } })}
  if (upload.complete) {return json(201, { offset: upload.size, attachment: reference(upload.id, upload.size) })}
  if (Number(at) !== upload.offset) {
    if (Number(at) + body.byteLength <= upload.offset) {
      if (upload.offset === upload.size) {
        upload.complete = true
        return json(201, { offset: upload.size, attachment: reference(upload.id, upload.size) })
      }
      return json(202, { offset: upload.offset })
    }
    return json(409, { error: { code: 'invalid-attachment', message: `The upload is ${upload.offset} bytes long.` } })
  }
  upload.bytes.set(body, upload.offset)
  upload.offset += body.byteLength
  if (upload.offset === upload.size) {upload.complete = true}
  return json(upload.complete ? 201 : 202, { offset: upload.offset, ...(upload.complete && { attachment: reference(upload.id, upload.size) }) })
}

const patchRequests = () => log.filter((entry) => entry.method === 'PATCH')

const bytes = (size: number) => Uint8Array.from({ length: size }, (_, at) => at % 251)

const file = (size: number, name = 'shot.png', type = 'image/png') => new File([bytes(size)], name, { type })

/** Byte-for-byte, counting only the first mismatch: spreading megabytes into two arrays costs seconds. */
const sameBytes = (actual: Uint8Array, expected: Uint8Array) => actual.length === expected.length && actual.every((byte, at) => byte === expected[at])

const realFetch = globalThis.fetch
const realDocument = (globalThis as { document?: unknown }).document

beforeEach(() => {
  uploads.clear()
  log.splice(0)
  nextId = 0
  interfere = () => undefined
  // `apiFetch` reads the CSRF cookie; there is no page here, so the document is the one thing it needs.
  ;(globalThis as { document?: unknown }).document = { cookie: '' }
  globalThis.fetch = Object.assign(fakeServer, { preconnect: realFetch.preconnect })
})

afterEach(() => {
  globalThis.fetch = realFetch
  ;(globalThis as { document?: unknown }).document = realDocument
})

describe('uploadAttachment', () => {
  test('a file goes in 1 MB chunks, in order, and answers the attachment', async () => {
    const attachment = await uploadAttachment('s1', file(2_500_000))
    const patches = patchRequests()
    expect(patches.map((entry) => entry.bytes)).toEqual([1024 * 1024, 1024 * 1024, 2_500_000 - 2 * 1024 * 1024])
    expect(patches.map((entry) => entry.at)).toEqual(['0', '1048576', '2097152'])
    expect(attachment).toEqual(reference('00000000-0000-4000-8000-000000000001', 2_500_000))
    expect(sameBytes(uploads.get(attachment.id)!.bytes, bytes(2_500_000))).toBe(true)
  })

  test('a chunk whose reply is lost is resumed from the offset the server reports', async () => {
    let dropped = false
    interfere = ({ method, body }) => {
      if (method !== 'PATCH' || dropped || body?.byteLength !== 1024 * 1024) {return undefined}
      dropped = true
      const upload = uploads.get('00000000-0000-4000-8000-000000000001')!
      upload.bytes.set(body, upload.offset)
      upload.offset += body.byteLength
      throw new Error('connection reset')
    }
    const attachment = await uploadAttachment('s1', file(1_500_000))
    expect(attachment.size).toBe(1_500_000)
    expect(log.filter((entry) => entry.method === 'GET').length).toBe(1)
    // The lost chunk is not sent again: the client asks the server where it stands and continues after it.
    expect(patchRequests().map((entry) => entry.at)).toEqual(['0', '1048576'])
    expect(sameBytes(uploads.get(attachment.id)!.bytes, bytes(1_500_000))).toBe(true)
  })

  test('a lost reply to the last chunk answers the attachment, since the upload id is the attachment id', async () => {
    let dropped = false
    interfere = ({ method }) => {
      if (method !== 'PATCH' || dropped) {return undefined}
      dropped = true
      const upload = uploads.get('00000000-0000-4000-8000-000000000001')!
      upload.bytes.set(new Uint8Array([1, 2, 3]), upload.offset)
      upload.offset += 3
      upload.complete = true
      throw new Error('connection reset')
    }
    const attachment = await uploadAttachment('s1', file(3))
    expect(attachment.id).toBe('00000000-0000-4000-8000-000000000001')
    expect(attachment.size).toBe(3)
    expect(patchRequests().map((entry) => [entry.at, entry.bytes])).toEqual([
      ['0', 3],
      ['0', 3],
    ])
  })

  test('a server that wrote the last bytes before failing still completes when the final chunk is resent', async () => {
    let dropped = false
    interfere = ({ method, body }) => {
      if (method !== 'PATCH' || dropped) {return undefined}
      dropped = true
      const upload = uploads.get('00000000-0000-4000-8000-000000000001')!
      upload.bytes.set(body!, upload.offset)
      upload.offset += body!.byteLength
      // Not marked complete yet: GET will report offset === size.
      throw new Error('connection reset')
    }
    const attachment = await uploadAttachment('s1', file(3))
    expect(attachment.id).toBe('00000000-0000-4000-8000-000000000001')
    expect(attachment.size).toBe(3)
    expect(log.filter((entry) => entry.method === 'GET').length).toBe(1)
    expect(patchRequests().map((entry) => [entry.at, entry.bytes])).toEqual([
      ['0', 3],
      ['0', 3],
    ])
  })

  test('an empty file needs no chunk', async () => {
    const attachment = await uploadAttachment('s1', file(0, 'empty.txt', 'text/plain'))
    expect(attachment.size).toBe(0)
    expect(log.map((entry) => entry.method)).toEqual(['POST'])
  })

  test('a refusal from the server becomes the message the composer shows', async () => {
    interfere = ({ method }) => (method === 'POST' ? json(413, { error: { code: 'attachment-too-large', message: 'too large' } }) : undefined)
    const error = await uploadAttachment('s1', file(10 * 1024 * 1024 + 1, 'big.bin', 'application/octet-stream')).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(AttachmentUploadError)
    expect(error).toMatchObject({ status: 413, code: 'attachment-too-large', message: 'big.bin is 10.0 MB; the maximum is 10 MB.' })
  })

  test('a file over the limit is named with its size before any request', () => {
    expect(oversizeMessage({ name: 'big.bin', size: 10 * 1024 * 1024 + 1 })).toBe('big.bin is 10.0 MB; the maximum is 10 MB.')
    expect(oversizeMessage({ name: 'ok.bin', size: 10 * 1024 * 1024 })).toBeUndefined()
  })
})
