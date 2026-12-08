import { maxAttachmentChunkBytes, paths } from '@bangent/protocol';
import { AttachmentTooLargeError, InvalidUploadError, MAX_ATTACHMENT_BYTES, UnknownAttachmentSessionError, UnknownUploadError, UploadOffsetError } from '../attachments/attachment-store';
import { ApiError, BodyTooLargeError, readBodyWithLimit, readJson } from '@bangent/internal/http'
import type { AgentRoutes, RouteDeps, SessionAccess } from './context'

/** Room for the multipart boundary and headers around a file at the size limit. */
const multipartOverhead = 64 * 1024

function contentDisposition(filename: string): string {
  const ascii = filename.replaceAll(/[^\u0020-\u007E]/g, '_').replaceAll(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

const tooLarge = (size: number) =>
  new ApiError(413, 'attachment-too-large', `The file is ${(size / (1024 * 1024)).toFixed(1)} MB; the maximum is ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB.`)

const chunkTooLarge = () =>
  new ApiError(413, 'attachment-too-large', `A chunk is at most ${(maxAttachmentChunkBytes / (1024 * 1024)).toFixed(1)} MB; send the file in chunks.`)

const reference = (sessionId: string, attachment: { id: string; filename: string; mediaType: string; size: number }) => ({
  id: attachment.id,
  filename: attachment.filename,
  mediaType: attachment.mediaType,
  size: attachment.size,
  url: paths.attachment(sessionId, attachment.id),
})

export function attachmentRoutes(app: AgentRoutes, { attachments }: RouteDeps, { rowOf }: SessionAccess) {
  app.post('/api/sessions/:id/attachments', async (c) => {
    const row = rowOf(c)
    const maxMultipartBytes = MAX_ATTACHMENT_BYTES + multipartOverhead
    let rawBody: Uint8Array<ArrayBuffer>
    try {
      rawBody = await readBodyWithLimit(c.req.raw, maxMultipartBytes)
    } catch (error) {
      if (error instanceof BodyTooLargeError) {throw tooLarge(Math.max(MAX_ATTACHMENT_BYTES + 1, error.bytes - multipartOverhead))}
      throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')
    }
    let file: File | string | null | undefined
    try {
      const form = await new Request(c.req.url, { method: 'POST', headers: c.req.raw.headers, body: rawBody }).formData()
      file = form.get('file')
    } catch {
      throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')
    }
    if (file === undefined || file === null || typeof file === 'string') {throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')}
    if (file.size > MAX_ATTACHMENT_BYTES) {throw tooLarge(file.size)}
    try {
      const saved = attachments.save({ sessionId: row.id, filename: file.name, mediaType: file.type, size: file.size, data: new Uint8Array(await file.arrayBuffer()) })
      return c.json({ attachment: reference(row.id, saved) }, 201)
    } catch (error) {
      if (error instanceof AttachmentTooLargeError) {throw tooLarge(error.size)}
      if (error instanceof UnknownAttachmentSessionError) {throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)}
      throw error
    }
  })

  /** The chunk's place is the server's: a client that lost count asks here and sends from the answer's `offset`. */
  app.post('/api/sessions/:id/attachments/uploads', async (c) => {
    const row = rowOf(c)
    const { filename, mediaType, size } = await readJson(c, '{ "filename": string, "mediaType": string, "size": number }')
    if (typeof filename !== 'string') {
      throw new ApiError(400, 'invalid-attachment', '"filename" must be a string.')
    }
    if (typeof mediaType !== 'string' || mediaType.length > 255) {throw new ApiError(400, 'invalid-attachment', '"mediaType" must be a string of at most 255 characters.')}
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {throw new ApiError(400, 'invalid-attachment', '"size" must be a length in bytes.')}
    if (size > MAX_ATTACHMENT_BYTES) {throw tooLarge(size)}
    try {
      const { upload, attachment } = attachments.beginUpload({ sessionId: row.id, filename, mediaType, size })
      return c.json({ upload, ...(attachment && { attachment: reference(row.id, attachment) }) }, 201)
    } catch (error) {
      if (error instanceof AttachmentTooLargeError) {throw tooLarge(error.size)}
      if (error instanceof InvalidUploadError) {throw new ApiError(400, 'invalid-attachment', error.message)}
      if (error instanceof UnknownAttachmentSessionError) {throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)}
      throw error
    }
  })

  app.get('/api/sessions/:id/attachments/uploads/:uploadId', (c) => {
    const row = rowOf(c)
    const upload = attachments.uploadState(row.id, c.req.param('uploadId'))
    if (!upload) {throw new ApiError(404, 'attachment-not-found', `No upload ${c.req.param('uploadId')} in session ${row.id}.`)}
    return c.json({ upload })
  })

  app.patch('/api/sessions/:id/attachments/uploads/:uploadId', async (c) => {
    const row = rowOf(c)
    const uploadId = c.req.param('uploadId')
    const at = c.req.header('upload-offset')
    if (at !== undefined && !/^\d{1,10}$/.test(at)) {throw new ApiError(400, 'invalid-attachment', '"upload-offset" must be the byte a chunk starts at.')}
    let chunk: Uint8Array
    try {
      chunk = await readBodyWithLimit(c.req.raw, maxAttachmentChunkBytes)
    } catch (error) {
      if (error instanceof BodyTooLargeError) {throw chunkTooLarge()}
      throw new ApiError(400, 'invalid-attachment', 'Body must be the next bytes of the file.')
    }
    if (chunk.byteLength === 0) {throw new ApiError(400, 'invalid-attachment', 'Body must be the next bytes of the file.')}
    try {
      const { offset, attachment } = attachments.appendUpload({ sessionId: row.id, uploadId, chunk, ...(at !== undefined && { offset: Number(at) }) })
      return c.json({ offset, ...(attachment && { attachment: reference(row.id, attachment) }) }, attachment ? 201 : 202)
    } catch (error) {
      if (error instanceof UnknownUploadError) {throw new ApiError(404, 'attachment-not-found', error.message)}
      if (error instanceof UnknownAttachmentSessionError) {throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)}
      if (error instanceof UploadOffsetError) {throw new ApiError(409, 'invalid-attachment', error.message)}
      if (error instanceof AttachmentTooLargeError) {throw tooLarge(error.size)}
      if (error instanceof InvalidUploadError) {throw new ApiError(400, 'invalid-attachment', error.message)}
      throw error
    }
  })

  app.delete('/api/sessions/:id/attachments/uploads/:uploadId', (c) => {
    attachments.cancelUpload(rowOf(c).id, c.req.param('uploadId'))
    return c.json({ ok: true })
  })

  app.get('/api/sessions/:id/attachments/:attachmentId', (c) => {
    const row = rowOf(c)
    const attachmentId = c.req.param('attachmentId')
    const stored = attachments.get(row.id, attachmentId)
    if (!stored) {throw new ApiError(404, 'attachment-not-found', `No attachment ${attachmentId} in session ${row.id}.`)}
    return new Response(Bun.file(stored.path), {
      headers: {
        'content-type': stored.mediaType,
        'content-disposition': contentDisposition(stored.filename),
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'",
        'cache-control': 'private, max-age=31536000, immutable',
      },
    })
  })
}
