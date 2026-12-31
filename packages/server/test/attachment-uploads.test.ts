import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ApiErrorBody, AttachmentChunkAnswer, AttachmentUploadAnswer } from '@bangent/protocol'
import { maxAttachmentBytes } from '@bangent/protocol'
import { boot, cleanup, parseTestBody, tempBase } from './helpers'
import type { Booted } from './helpers'

let instance: Booted

beforeAll(async () => {instance = await boot(tempBase())})
afterAll(async () => {
  await instance?.close()
  cleanup()
})

async function server(sessionId?: string) {
  const { app, call, base } = instance
  const id = sessionId ?? await instance.session()
  const root = join(base, 'data', 'attachments')
  const send = (method: string, path: string, init: RequestInit = {}) => app.fetch(new Request(`http://localhost${path}`, { method, ...init }))

  return {
    id,
    root,
    call,
    send,
    begin: <T = AttachmentUploadAnswer>(size: number, filename = 'notes.txt', mediaType = 'text/plain') => call<T>('POST', `/api/sessions/${id}/attachments/uploads`, { filename, mediaType, size }),
    append: (uploadId: string, chunk: Uint8Array<ArrayBuffer>, offset?: number) =>
      send('PATCH', `/api/sessions/${id}/attachments/uploads/${uploadId}`, {
        headers: { 'content-type': 'application/octet-stream', ...(offset !== undefined && { 'upload-offset': String(offset) }) },
        body: chunk,
      }),
    state: (uploadId: string) => call<AttachmentUploadAnswer>('GET', `/api/sessions/${id}/attachments/uploads/${uploadId}`),
    download: (attachmentId: string) => send('GET', `/api/sessions/${id}/attachments/${attachmentId}`),
  }
}

const bytes = (text: string) => new TextEncoder().encode(text)

const answer = async <T = AttachmentChunkAnswer>(response: Response) => ({ status: response.status, body: parseTestBody<T>(await response.text()) })

describe('resumable attachment uploads', () => {
  test('a file arrives in chunks and becomes one attachment with the same id', async () => {
    const s = await server()
    const begun = await s.begin(11, '../../notes.txt', 'text/plain; charset=utf-8')
    expect(begun.status).toBe(201)
    const uploadId = begun.body.upload.id
    expect(begun.body.upload).toMatchObject({ id: uploadId, filename: 'notes.txt', mediaType: 'text/plain', size: 11, offset: 0 })

    const first = await answer(await s.append(uploadId, bytes('hello ')))
    expect(first).toEqual({ status: 202, body: { offset: 6 } })
    const second = await answer(await s.append(uploadId, bytes('notes'), 6))
    expect(second.status).toBe(201)
    expect(second.body.attachment).toMatchObject({ id: uploadId, filename: 'notes.txt', mediaType: 'text/plain', size: 11, url: `/api/sessions/${s.id}/attachments/${uploadId}` })

    expect(second.body.offset).toBe(11)
    expect((await s.state(uploadId)).status).toBe(404)
    const downloaded = await s.download(uploadId)
    expect(downloaded.status).toBe(200)
    expect(await downloaded.text()).toBe('hello notes')
    expect(downloaded.headers.get('content-type')).toBe('text/plain')
    expect(readdirSync(join(s.root, s.id, '.uploads'))).toEqual([])
    expect(existsSync(join(s.root, s.id, uploadId))).toBe(true)
  })

  test('a dropped upload resumes from the reported offset after a server restart', async () => {
    const first = await server()
    const uploadId = (await first.begin(9)).body.upload.id
    expect((await first.append(uploadId, bytes('abc'))).status).toBe(202)

    await instance.close()
    instance = await boot(instance.base)
    const s = await server(first.id)
    const resumed = (await s.state(uploadId)).body.upload
    expect(resumed).toMatchObject({ id: uploadId, size: 9, offset: 3 })
    const rest = await answer(await s.append(uploadId, bytes('defghi'), resumed.offset))
    expect(rest.status).toBe(201)
    expect(rest.body.attachment).toMatchObject({ id: uploadId, size: 9 })
    expect((await s.state(uploadId)).status).toBe(404)
    expect(await (await s.download(uploadId)).text()).toBe('abcdefghi')
  })

  test('a chunk the server already has is answered, not written twice', async () => {
    const s = await server()
    const uploadId = (await s.begin(6)).body.upload.id
    expect((await s.append(uploadId, bytes('abc'), 0)).status).toBe(202)
    const repeated = await answer(await s.append(uploadId, bytes('abc'), 0))
    expect(repeated).toEqual({ status: 202, body: { offset: 3 } })
    const done = await answer(await s.append(uploadId, bytes('def'), 3))
    expect(done.status).toBe(201)
    const repeatedFinal = await answer(await s.append(uploadId, bytes('def'), 3))
    expect(repeatedFinal.status).toBe(201)
    expect(repeatedFinal.body).toEqual(done.body)
    expect(await (await s.download(uploadId)).text()).toBe('abcdef')
  })

  test('a chunk from further ahead is refused with the offset to resume from', async () => {
    const s = await server()
    const uploadId = (await s.begin(6)).body.upload.id
    await s.append(uploadId, bytes('abc'), 0)
    const jumped = await answer<ApiErrorBody>(await s.append(uploadId, bytes('def'), 4))
    expect(jumped.status).toBe(409)
    expect(jumped.body.error).toMatchObject({ code: 'invalid-attachment' })
    expect(jumped.body.error.message).toContain('from byte 3')
    expect((await s.append(uploadId, bytes('def'), 3)).status).toBe(201)
  })

  test('an empty file needs no chunk, and a blank filename falls back to attachment', async () => {
    const s = await server()
    const begun = await s.begin(0, 'empty.txt', 'text/plain')
    expect(begun.status).toBe(201)
    expect(begun.body.upload.offset).toBe(0)
    expect(begun.body.attachment).toMatchObject({ filename: 'empty.txt', size: 0 })
    if (!begun.body.attachment) {throw new Error('Expected a completed empty attachment')}
    expect(await (await s.download(begun.body.attachment.id)).text()).toBe('')

    const unnamed = await s.begin(0, '', 'application/octet-stream')
    expect(unnamed.status).toBe(201)
    expect(unnamed.body.attachment).toMatchObject({ filename: 'attachment', size: 0 })
  })

  test('a file over the limit is refused before a byte is sent', async () => {
    const s = await server()
    const refused = await s.begin<ApiErrorBody>(maxAttachmentBytes + 1)
    expect(refused.status).toBe(413)
    expect(refused.body.error.code).toBe('attachment-too-large')
    expect(existsSync(join(s.root, s.id))).toBe(false)
  })

  test('a chunk over a megabyte, or past the declared size, is refused', async () => {
    const s = await server()
    const uploadId = (await s.begin(4)).body.upload.id
    expect((await s.append(uploadId, new Uint8Array(1024 * 1024 + 1))).status).toBe(413)
    const past = await answer<ApiErrorBody>(await s.append(uploadId, bytes('abcde'), 0))
    expect(past.status).toBe(400)
    expect(past.body.error.code).toBe('invalid-attachment')
    expect((await s.append(uploadId, bytes(''))).status).toBe(400)
  })

  test('a chunked upload without Content-Length is rejected with 413 as soon as bytes exceed the limit', async () => {
    const s = await server()
    const uploadId = (await s.begin(2 * 1024 * 1024)).body.upload.id
    let pulled = 0
    const chunkSize = 128 * 1024
    const totalChunks = 32
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= totalChunks) {
          controller.close()
          return
        }
        pulled++
        controller.enqueue(new Uint8Array(chunkSize))
      },
    })
    const response = await s.send('PATCH', `/api/sessions/${s.id}/attachments/uploads/${uploadId}`, {
      headers: { 'content-type': 'application/octet-stream', 'upload-offset': '0' },
      body: stream,
    })
    const body = await answer<ApiErrorBody>(response)
    expect(body.status).toBe(413)
    expect(body.body.error.code).toBe('attachment-too-large')
    expect(pulled).toBeLessThan(totalChunks)
  })

  test('an oversized streamed JSON body without Content-Length is rejected with 413', async () => {
    const s = await server()
    let pulled = 0
    const piece = new TextEncoder().encode('a'.repeat(128 * 1024))
    const totalPieces = 24
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"filename":"'))
      },
      pull(controller) {
        if (pulled >= totalPieces) {
          controller.enqueue(new TextEncoder().encode('","mediaType":"text/plain","size":1}'))
          controller.close()
          return
        }
        pulled++
        controller.enqueue(piece)
      },
    })
    const response = await s.send('POST', `/api/sessions/${s.id}/attachments/uploads`, {
      headers: { 'content-type': 'application/json' },
      body: stream,
    })
    expect(response.status).toBe(413)
    expect(pulled).toBeLessThan(totalPieces)
  })

  test('cancelling drops the part file and the upload', async () => {
    const s = await server()
    const uploadId = (await s.begin(4)).body.upload.id
    await s.append(uploadId, bytes('ab'), 0)
    expect((await s.call('DELETE', `/api/sessions/${s.id}/attachments/uploads/${uploadId}`)).status).toBe(200)
    expect((await s.state(uploadId)).status).toBe(404)
    expect(readdirSync(join(s.root, s.id, '.uploads'))).toEqual([])
  })

  test('an unknown upload is not found, and another session cannot continue it', async () => {
    const s = await server()
    const uploadId = (await s.begin(4)).body.upload.id
    expect((await s.state('00000000-0000-4000-8000-000000000000')).status).toBe(404)
    expect((await s.state('not-a-uuid')).status).toBe(404)
    expect((await s.append('not-a-uuid', bytes('ab'), 0)).status).toBe(404)
    const other = await instance.session()
    const foreign = await s.send('PATCH', `/api/sessions/${other}/attachments/uploads/${uploadId}`, {
      headers: { 'content-type': 'application/octet-stream', 'upload-offset': '0' },
      body: bytes('ab'),
    })
    expect(foreign.status).toBe(404)
  })
})
