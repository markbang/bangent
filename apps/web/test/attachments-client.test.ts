import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { paths } from '@bangent/sdk'
import { boot, cleanup, tempBase } from '../../../packages/server/test/helpers'
import type { Booted } from '../../../packages/server/test/helpers'
import { AttachmentUploadError, oversizeMessage, uploadAttachment } from '../src/chat/attachments-client'

const realFetch = globalThis.fetch
const chunk = 1024 * 1024
let server: Booted
let attachmentsRoot: string

beforeAll(async () => {
  const base = tempBase()
  attachmentsRoot = `${base}/attachments`
  server = await boot(base, { attachmentsRoot })
})

afterEach(() => {globalThis.fetch = realFetch})
afterAll(async () => {
  await server?.close()
  cleanup()
})

async function connect(fault?: 'lose reply' | 'crash before completion') {
  const id = await server.session()
  const offsets: Array<string | null> = []
  const states: Array<Response> = []
  const send = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(typeof input === 'string' ? new URL(input, 'http://localhost') : input, init)
    if (request.method === 'PATCH') {
      offsets.push(request.headers.get('upload-offset'))
      if (offsets.length === 1 && fault === 'crash before completion') {
        // ADR 0015: a crash can leave all bytes on disk before the part is renamed.
        const uploadId = new URL(request.url).pathname.split('/').at(-1)
        await Bun.write(`${attachmentsRoot}/${id}/.uploads/${uploadId}.part`, request)
        throw new Error('connection reset')
      }
    }
    const response = await server.app.fetch(request)
    if (request.method === 'GET') {states.push(response.clone())}
    if (request.method === 'PATCH' && offsets.length === 1 && fault === 'lose reply' && response.ok) {
      throw new Error('connection reset')
    }
    return response
  }
  globalThis.fetch = Object.assign(send, { preconnect: realFetch.preconnect })
  return { id, offsets, states }
}

async function roundTrip(id: string, size: number) {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) {bytes[i] = i % 251}
  const file = new File([bytes], 'shot.png', { type: 'image/png' })
  const attachment = await uploadAttachment(id, file)
  expect(attachment).toMatchObject({ filename: file.name, mediaType: file.type, size })
  expect(attachment.url).toBe(paths.attachment(id, attachment.id))
  const download = await server.request('GET', attachment.url)
  expect(download.status).toBe(200)
  expect(Bun.deepEquals(new Uint8Array(await download.arrayBuffer()), bytes)).toBe(true)
}

describe('uploadAttachment', () => {
  test('a file goes in 1 MB chunks in order and downloads unchanged', async () => {
    const { id, offsets } = await connect()
    await roundTrip(id, 2_500_000)
    expect(offsets).toEqual(['0', String(chunk), String(2 * chunk)])
  })

  test('a lost reply resumes from the server offset without sending the accepted chunk again', async () => {
    const { id, offsets, states } = await connect('lose reply')
    await roundTrip(id, 1_500_000)
    expect(states).toHaveLength(1)
    expect(await states[0].json()).toMatchObject({ upload: { offset: chunk } })
    expect(offsets).toEqual(['0', String(chunk)])
  })

  test('a lost final reply retries the last chunk even though the upload is gone', async () => {
    const { id, offsets, states } = await connect('lose reply')
    await roundTrip(id, 3)
    expect(states.map(response => response.status)).toEqual([404])
    expect(offsets).toEqual(['0', '0'])
  })

  test('retrying the final chunk completes a full part left by a crash', async () => {
    const { id, offsets, states } = await connect('crash before completion')
    await roundTrip(id, 3)
    expect(states).toHaveLength(1)
    expect(await states[0].json()).toMatchObject({ upload: { offset: 3 } })
    expect(offsets).toEqual(['0', '0'])
  })

  test('an empty file needs no chunk', async () => {
    const { id, offsets } = await connect()
    await roundTrip(id, 0)
    expect(offsets).toEqual([])
  })

  test('a refusal from the server becomes the message the composer shows', async () => {
    const { id, offsets } = await connect()
    const file = new File([new Uint8Array(10 * chunk + 1)], 'big.bin')
    const error = await uploadAttachment(id, file).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(AttachmentUploadError)
    expect(error).toMatchObject({ status: 413, code: 'attachment-too-large', message: 'big.bin is 10.0 MB; the maximum is 10 MB.' })
    expect(offsets).toEqual([])
  })

  test('a file over the limit is named with its size before any request', () => {
    expect(oversizeMessage({ name: 'big.bin', size: 10 * chunk + 1 })).toBe('big.bin is 10.0 MB; the maximum is 10 MB.')
    expect(oversizeMessage({ name: 'ok.bin', size: 10 * chunk })).toBeUndefined()
  })
})
