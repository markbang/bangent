import { ApiError, readBodyWithLimit, readJson } from '@bangent/internal/http'
import { maxAttachmentBytes, maxAttachmentChunkBytes, paths } from '@bangent/protocol'
import type { AttachmentUpload } from '@bangent/protocol'
import type { Hono } from 'hono'
import type { AuthEnv } from '../src/auth/http'

const missing = () => new ApiError(404, 'attachment-not-found', 'Attachment unavailable.')
const invalid = () => new ApiError(400, 'invalid-attachment', 'Invalid file or upload chunk.')
const large = () => new ApiError(413, 'attachment-too-large', 'The maximum attachment size is 10 MiB.')
export const download = (type: string, filename = 'file') => ({
  'content-type': type,
  'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "sandbox; default-src 'none'",
  'cross-origin-resource-policy': 'same-origin',
})

type Upload = AttachmentUpload & { session: string; object: string | null }
function result(row: Upload) {
  const { session, object, ...upload } = row
  const { id, filename, mediaType, size } = upload
  return { upload, ...(object && { attachment: { id, filename, mediaType, size, url: paths.attachment(session, id) } }) }
}

export class Attachments {
  constructor(
    private sql: SqlStorage,
    private bucket: R2Bucket,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY,session TEXT,filename TEXT,mediaType TEXT,size INTEGER,offset INTEGER,object TEXT);
      CREATE TABLE IF NOT EXISTS chunks(id TEXT, pos INTEGER, data BLOB, PRIMARY KEY(id,pos))`)
  }
  all(session: string) {
    return this.sql.exec<Upload>('SELECT * FROM uploads WHERE session=? AND object IS NOT NULL', session).toArray()
  }
  private get(id: string, session?: string) {
    const row = this.sql.exec<Upload>('SELECT * FROM uploads WHERE id=?', id).toArray()[0]
    if (!row || (session !== undefined && row.session !== session)) {
      throw missing()
    }
    return row
  }
  async read(id: string, session?: string) {
    const { filename, mediaType, object } = this.get(id, session)
    const file = object && (await this.bucket.get(object))
    if (!file) {
      throw missing()
    }
    return { filename, mediaType, data: new Uint8Array(await file.arrayBuffer()) }
  }
  async purge(session: string) {
    const keys = this.all(session).flatMap((u) => (u.object ? [u.object] : []))
    for (let offset = 0; offset < keys.length; offset += 1000) {
      await this.bucket.delete(keys.slice(offset, offset + 1000))
    }
    this.sql.exec('DELETE FROM chunks WHERE id IN (SELECT id FROM uploads WHERE session=?)', session)
    this.sql.exec('DELETE FROM uploads WHERE session=?', session)
  }
  private async append(row: Upload, data: Uint8Array) {
    if (row.object || data.byteLength + row.offset > row.size) {
      throw invalid()
    }
    const offset = row.offset + data.length
    if (offset < row.size) {
      this.sql.exec('INSERT INTO chunks VALUES(?,?,?)', row.id, row.offset, data)
      this.sql.exec('UPDATE uploads SET offset=? WHERE id=?', offset, row.id)
      return result({ ...row, offset })
    }
    const body = new Uint8Array(row.size)
    for (const part of this.sql.exec<{ pos: number; data: ArrayBuffer }>('SELECT pos,data FROM chunks WHERE id=?', row.id)) {
      body.set(new Uint8Array(part.data), part.pos)
    }
    body.set(data, row.offset)
    const object = `attachments/${row.session}/${crypto.randomUUID()}`
    await this.bucket.put(object, body)
    if (
      !this.sql.exec(
        'UPDATE uploads SET offset=?, object=? WHERE id=? AND object IS NULL AND offset=?',
        offset,
        object,
        row.id,
        row.offset,
      ).rowsWritten
    ) {
      await this.bucket.delete(object)
      throw new ApiError(409, 'invalid-attachment', 'Reload the upload offset.')
    }
    this.sql.exec('DELETE FROM chunks WHERE id=?', row.id)
    return result({ ...row, offset, object })
  }
  async add(
    session: string,
    filename: string,
    mediaType: string,
    size: number,
    data?: Uint8Array,
    id: string = crypto.randomUUID(),
  ) {
    if (size > maxAttachmentBytes) {
      throw large()
    }
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      !filename ||
      filename.length > 512 ||
      mediaType.length > 255 ||
      /[\p{Cc}\p{Cs}]/u.test(filename + mediaType)
    ) {
      throw invalid()
    }
    this.sql.exec('INSERT INTO uploads VALUES(?,?,?,?,?,0,NULL)', id, session, filename, mediaType, size)
    const row = this.get(id, session)
    return data || !size ? this.append(row, data ?? new Uint8Array()) : result(row)
  }
  routes(app: Hono<AuthEnv>) {
    const root = '/api/sessions/:id/attachments'
    app.post(root, async (c) => {
      const body = await readBodyWithLimit(c.req.raw, maxAttachmentBytes + 65_536).catch(() => {
        throw large()
      })
      const file = (
        await new Request(c.req.url, { method: 'POST', body, headers: c.req.raw.headers }).formData().catch(() => {
          throw invalid()
        })
      ).get('file')
      if (!file || typeof file === 'string') {
        throw invalid()
      }
      const { attachment } = await this.add(
        c.req.param('id'),
        file.name,
        file.type,
        file.size,
        new Uint8Array(await file.arrayBuffer()),
      )
      return c.json({ attachment }, 201)
    })
    app.post(`${root}/uploads`, async (c) => {
      const { filename, mediaType, size } = await readJson(c, 'Upload metadata')
      if (typeof filename !== 'string' || typeof mediaType !== 'string' || typeof size !== 'number') {
        throw invalid()
      }
      return c.json(await this.add(c.req.param('id'), filename, mediaType, size), 201)
    })
    app.get(`${root}/uploads/:upload`, (c) => c.json(result(this.get(c.req.param('upload'), c.req.param('id')))))
    app.delete(`${root}/uploads/:upload`, (c) => {
      const upload = this.get(c.req.param('upload'), c.req.param('id'))
      if (!upload.object) {
        this.sql.exec('DELETE FROM chunks WHERE id=?', upload.id)
        this.sql.exec('DELETE FROM uploads WHERE id=?', upload.id)
      }
      return c.body(null, 204)
    })
    app.patch(`${root}/uploads/:upload`, async (c) => {
      const bytes = await readBodyWithLimit(c.req.raw, maxAttachmentChunkBytes).catch(() => {
        throw large()
      })
      const upload = this.get(c.req.param('upload'), c.req.param('id'))
      const offset = c.req.header('upload-offset')
      if (offset !== undefined && offset !== String(upload.offset)) {
        throw new ApiError(409, 'invalid-attachment', 'Reload the upload offset.')
      }
      if (!bytes.length) {
        throw invalid()
      }
      const answer = await this.append(upload, bytes)
      return c.json({ offset: answer.upload.offset, attachment: answer.attachment }, answer.attachment ? 201 : 202)
    })
    app.get(`${root}/:file`, async (c) => {
      const file = await this.read(c.req.param('file'), c.req.param('id'))
      return new Response(file.data, { headers: download(file.mediaType || 'application/octet-stream', file.filename) })
    })
  }
}
