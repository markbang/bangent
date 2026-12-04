import { maxAttachmentBytes } from '@bangent/protocol'
import type { Database } from 'bun:sqlite'
import { lstatSync, mkdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { openDatabase } from '@bangent/internal/database'

export const MAX_ATTACHMENT_BYTES = maxAttachmentBytes

const sessionIdPattern = /^[A-Za-z0-9_-]{1,80}$/
const attachmentIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const mediaTypePattern = /^[A-Za-z0-9!#$&^_.+-]{1,127}\/[A-Za-z0-9!#$&^_.+-]{1,127}$/
const fallbackMediaType = 'application/octet-stream'

/** This file's directory is `packages/agent/src/attachments`, so the repository root is four levels up. */
const repositoryRoot = join(import.meta.dir, '..', '..', '..', '..')

/** `BANGENT_ATTACHMENTS_ROOT`, else `<repo>/.data/attachments`, wherever the server was launched from. */
export function defaultAttachmentsRoot(): string {
  return process.env.BANGENT_ATTACHMENTS_ROOT ?? join(repositoryRoot, '.data', 'attachments')
}

export class AttachmentTooLargeError extends Error {
  constructor(readonly size: number) {
    super(`The attachment is ${size} bytes; the maximum is ${MAX_ATTACHMENT_BYTES} bytes (10 MB).`)
  }
}

export class UnknownAttachmentSessionError extends Error {
  constructor(readonly sessionId: string) {
    super(`No session ${sessionId} to attach to.`)
  }
}

export class UnknownUploadError extends Error {
  constructor(readonly uploadId: string) {
    super(`No upload ${uploadId} in this session.`)
  }
}

/** The chunk does not start where the server stopped: `offset` is where the next chunk must start. */
export class UploadOffsetError extends Error {
  constructor(readonly offset: number) {
    super(`The upload is ${offset} bytes long; send the next chunk from byte ${offset}.`)
  }
}

export class InvalidUploadError extends Error {}

export class InvalidAttachmentIdError extends Error {}

/** An abandoned upload is dropped after this long, part file and row: a client that came back later starts again. */
export const uploadTimeoutMs = 24 * 60 * 60 * 1000

/** Part files live beside the attachments of their session, in a directory that is never served. */
const uploadsDirName = '.uploads'

export type AttachmentInput = { sessionId: string; filename: string; mediaType: string; data: Uint8Array; size?: number }

export type Attachment = { id: string; sessionId: string; filename: string; mediaType: string; size: number; createdAt: number }

export type StoredAttachment = Attachment & { path: string }

/** A resumable upload in progress: `offset` bytes have landed, of `size`. */
export type Upload = { id: string; sessionId: string; filename: string; mediaType: string; size: number; offset: number }

export type BeginUploadInput = { sessionId: string; filename: string; mediaType: string; size: number }

export type AppendUploadInput = { sessionId: string; uploadId: string; chunk: Uint8Array; offset?: number }

/** The next offset, and the attachment once the last byte has landed. */
export type AppendUploadResult = { offset: number; attachment?: Attachment }

export type AttachmentStoreOptions = { path?: string; root: string }

type AttachmentRow = { attachment_id: string; session_id: string; filename: string; media_type: string; size: number; created_at: number }
type UploadRow = { upload_id: string; session_id: string; filename: string; media_type: string; size: number; created_at: number }

/** The basename of a client-supplied name, without control characters; never used in a path. */
export function sanitizeFilename(name: string): string {
  const clean = Array.from(basename(name.replaceAll('\\', '/')))
    .filter((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
    .join('')
    .trim()
  return clean === '' || clean === '.' || clean === '..' ? 'attachment' : clean.slice(0, 255)
}

const sanitizeMediaType = (mediaType: string) => {
  const clean = mediaType.split(';')[0].trim().toLowerCase()
  return mediaTypePattern.test(clean) ? clean : fallbackMediaType
}

function assertSessionId(sessionId: string): void {
  if (!sessionIdPattern.test(sessionId)) {
    throw new InvalidAttachmentIdError(`Session id ${JSON.stringify(sessionId)} must match ${sessionIdPattern.source}.`)
  }
}

const isRealDirectory = (path: string) => {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Attachment bytes on disk at `<root>/<sessionId>/<attachmentId>`, metadata in SQLite next to the
 * sessions. Paths are built only from a validated session id and a generated UUID.
 */
export class AttachmentStore {
  readonly #db: Database
  readonly #root: string
  #closed = false

  constructor({ path, root }: AttachmentStoreOptions) {
    this.#db = openDatabase(path)
    mkdirSync(root, { recursive: true })
    this.#root = realpathSync(root)
  }

  get root(): string { return this.#root }

  save({ sessionId, filename, mediaType, data, size }: AttachmentInput): Attachment {
    assertSessionId(sessionId)
    if (data.byteLength > MAX_ATTACHMENT_BYTES || (size ?? 0) > MAX_ATTACHMENT_BYTES) {
      throw new AttachmentTooLargeError(Math.max(data.byteLength, size ?? 0))
    }
    const known = this.#db.query('SELECT 1 FROM sessions WHERE session_id = ?').get(sessionId)
    if (!known) {throw new UnknownAttachmentSessionError(sessionId)}

    const dir = this.#sessionDir(sessionId)
    mkdirSync(dir, { recursive: true })
    if (!isRealDirectory(dir)) {throw new Error(`Attachment directory ${dir} is not a plain directory.`)}

    const attachment: Attachment = {
      id: crypto.randomUUID(),
      sessionId,
      filename: sanitizeFilename(filename),
      mediaType: sanitizeMediaType(mediaType),
      size: data.byteLength,
      createdAt: Date.now(),
    }
    const file = join(dir, attachment.id)
    writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
    try {
      this.#db
        .query(
          'INSERT INTO attachments (attachment_id, session_id, user_id, filename, media_type, size, created_at) SELECT ?, session_id, user_id, ?, ?, ?, ? FROM sessions WHERE session_id = ?',
        )
        .run(attachment.id, attachment.filename, attachment.mediaType, attachment.size, attachment.createdAt, sessionId)
    } catch (error) {
      unlinkSync(file)
      throw error
    }
    return attachment
  }

  /** Whether an attachment record exists for `sessionId` and `attachmentId`, regardless of where its file lives on disk. */
  has(sessionId: string, attachmentId: string): boolean {
    if (!sessionIdPattern.test(sessionId) || !attachmentIdPattern.test(attachmentId)) {return false}
    return this.#db
      .query('SELECT 1 FROM attachments WHERE attachment_id = ? AND session_id = ?')
      .get(attachmentId, sessionId) !== null
  }

  /** The attachment when it belongs to `sessionId` and its file is a regular file inside that session's directory. */
  get(sessionId: string, attachmentId: string): StoredAttachment | undefined {
    if (!sessionIdPattern.test(sessionId) || !attachmentIdPattern.test(attachmentId)) {return undefined}
    const row = this.#db
      .query<AttachmentRow, [string, string]>(
        'SELECT attachment_id, session_id, filename, media_type, size, created_at FROM attachments WHERE attachment_id = ? AND session_id = ?',
      )
      .get(attachmentId, sessionId)
    if (!row) {return undefined}
    const dir = this.#sessionDir(sessionId)
    const path = join(dir, attachmentId)
    if (!path.startsWith(dir + sep) || !isRealDirectory(dir)) {return undefined}
    try {
      if (!lstatSync(path).isFile()) {return undefined}
    } catch {
      return undefined
    }
    return {
      id: row.attachment_id,
      sessionId: row.session_id,
      filename: row.filename,
      mediaType: row.media_type,
      size: row.size,
      createdAt: row.created_at,
      path,
    }
  }

  /** Deletes the session's metadata rows and its directory; links inside are removed, never followed. */
  removeSession(sessionId: string): void {
    assertSessionId(sessionId)
    this.#db.query('DELETE FROM attachments WHERE session_id = ?').run(sessionId)
    this.#db.query('DELETE FROM attachment_uploads WHERE session_id = ?').run(sessionId)
    rmSync(this.#sessionDir(sessionId), { recursive: true, force: true })
  }

  /**
   * Starts a resumable upload: an empty part file and its metadata, which a later request continues. A zero-byte file is saved
   * at once, so it needs no chunk.
   */
  beginUpload({ sessionId, filename, mediaType, size }: BeginUploadInput): { upload: Upload; attachment?: Attachment } {
    assertSessionId(sessionId)
    if (!Number.isSafeInteger(size) || size < 0) {throw new InvalidUploadError(`${size} is not a length in bytes.`)}
    if (size > MAX_ATTACHMENT_BYTES) {throw new AttachmentTooLargeError(size)}
    if (!this.#db.query('SELECT 1 FROM sessions WHERE session_id = ?').get(sessionId)) {throw new UnknownAttachmentSessionError(sessionId)}

    this.#dropExpiredUploads()
    const dir = this.#uploadsDir(sessionId)
    mkdirSync(dir, { recursive: true })
    if (!isRealDirectory(dir)) {throw new Error(`Upload directory ${dir} is not a plain directory.`)}

    const upload: Upload = {
      id: crypto.randomUUID(),
      sessionId,
      filename: sanitizeFilename(filename),
      mediaType: sanitizeMediaType(mediaType),
      size,
      offset: 0,
    }
    writeFileSync(this.#partPath(sessionId, upload.id), new Uint8Array(0), { flag: 'wx', mode: 0o600 })
    try {
      this.#db
        .query('INSERT INTO attachment_uploads (upload_id, session_id, filename, media_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(upload.id, sessionId, upload.filename, upload.mediaType, upload.size, Date.now())
    } catch (error) {
      unlinkSync(this.#partPath(sessionId, upload.id))
      throw error
    }
    return size === 0 ? { upload, attachment: this.#complete(upload) } : { upload }
  }

  /** Where a dropped upload continues from: the bytes already on disk, for a client that lost its own count. */
  uploadState(sessionId: string, uploadId: string): Upload | undefined {
    if (!sessionIdPattern.test(sessionId) || !attachmentIdPattern.test(uploadId)) {return undefined}
    const row = this.#db
      .query<UploadRow, [string, string]>('SELECT upload_id, session_id, filename, media_type, size, created_at FROM attachment_uploads WHERE upload_id = ? AND session_id = ?')
      .get(uploadId, sessionId)
    if (!row) {return undefined}
    const offset = this.#partOffset(sessionId, uploadId)
    if (offset === undefined) {return undefined}
    return {
      id: row.upload_id,
      sessionId: row.session_id,
      filename: row.filename,
      mediaType: row.media_type,
      size: row.size,
      offset: Math.min(offset, row.size),
    }
  }

  /**
   * Appends one chunk at the upload's current offset. `offset` is where the client believes it is: a chunk the server already
   * has is answered without being written again, a chunk from further ahead is refused. The chunk that reaches `size` saves the
   * attachment. A repeat of that chunk finds the finished attachment and answers it, so a lost reply costs nothing.
   */
  appendUpload({ sessionId, uploadId, chunk, offset }: AppendUploadInput): AppendUploadResult {
    assertSessionId(sessionId)
    if (!attachmentIdPattern.test(uploadId)) {throw new UnknownUploadError(uploadId)}
    if (chunk.byteLength > MAX_ATTACHMENT_BYTES) {throw new AttachmentTooLargeError(chunk.byteLength)}

    const upload = this.uploadState(sessionId, uploadId)
    if (!upload) {
      const finished = this.get(sessionId, uploadId)
      if (finished) {return { offset: finished.size, attachment: finished }}
      throw new UnknownUploadError(uploadId)
    }
    if (offset !== undefined && offset !== upload.offset) {
      if (offset + chunk.byteLength <= upload.offset) {
        return upload.offset === upload.size ? { offset: upload.size, attachment: this.#complete(upload) } : { offset: upload.offset }
      }
      throw new UploadOffsetError(upload.offset)
    }
    if (upload.offset === upload.size && chunk.byteLength === 0) {
      return { offset: upload.size, attachment: this.#complete(upload) }
    }
    if (upload.offset + chunk.byteLength > upload.size) {
      throw new InvalidUploadError(`${chunk.byteLength} bytes from ${upload.offset} run past the declared ${upload.size}.`)
    }

    writeFileSync(this.#partPath(sessionId, uploadId), chunk, { flag: 'a', mode: 0o600 })
    const next = upload.offset + chunk.byteLength
    return next === upload.size ? { offset: next, attachment: this.#complete(upload) } : { offset: next }
  }

  /** Drops a part file and its row; a client that sends nothing more starts over. */
  cancelUpload(sessionId: string, uploadId: string): void {
    assertSessionId(sessionId)
    if (!attachmentIdPattern.test(uploadId)) {return}
    this.#dropUpload(sessionId, uploadId)
  }

  close(): void {
    if (this.#closed) {return}
    this.#closed = true
    this.#db.close()
  }

  #sessionDir(sessionId: string): string {
    return join(this.#root, sessionId)
  }

  #uploadsDir(sessionId: string): string {
    return join(this.#sessionDir(sessionId), uploadsDirName)
  }

  #partPath(sessionId: string, uploadId: string): string {
    return join(this.#uploadsDir(sessionId), `${uploadId}.part`)
  }

  /** The bytes a part file holds, which is where the next chunk starts; undefined when the file is gone. */
  #partOffset(sessionId: string, uploadId: string): number | undefined {
    const dir = this.#uploadsDir(sessionId)
    if (!isRealDirectory(dir)) {return undefined}
    try {
      const info = lstatSync(this.#partPath(sessionId, uploadId))
      return info.isFile() ? info.size : undefined
    } catch {
      return undefined
    }
  }

  /** Moves a complete part file next to the session's attachments and records it: the upload's id becomes the attachment's. */
  #complete(upload: Upload): Attachment {
    const dir = this.#sessionDir(upload.sessionId)
    mkdirSync(dir, { recursive: true })
    if (!isRealDirectory(dir)) {throw new Error(`Attachment directory ${dir} is not a plain directory.`)}
    const file = join(dir, upload.id)
    renameSync(this.#partPath(upload.sessionId, upload.id), file)
    const attachment: Attachment = {
      id: upload.id,
      sessionId: upload.sessionId,
      filename: upload.filename,
      mediaType: upload.mediaType,
      size: upload.size,
      createdAt: Date.now(),
    }
    try {
      this.#db.transaction(() => {
        const inserted = this.#db
          .query(
            'INSERT INTO attachments (attachment_id, session_id, user_id, filename, media_type, size, created_at) SELECT ?, session_id, user_id, ?, ?, ?, ? FROM sessions WHERE session_id = ?',
          )
          .run(attachment.id, attachment.filename, attachment.mediaType, attachment.size, attachment.createdAt, upload.sessionId)
        if (inserted.changes !== 1) {throw new UnknownAttachmentSessionError(upload.sessionId)}
        this.#db.query('DELETE FROM attachment_uploads WHERE upload_id = ? AND session_id = ?').run(upload.id, upload.sessionId)
      })()
    } catch (error) {
      unlinkSync(file)
      throw error
    }
    return attachment
  }

  #dropUpload(sessionId: string, uploadId: string): void {
    this.#db.query('DELETE FROM attachment_uploads WHERE upload_id = ? AND session_id = ?').run(uploadId, sessionId)
    rmSync(this.#partPath(sessionId, uploadId), { force: true })
  }

  /** Drops abandoned uploads across all sessions, so no part file outlives the 24 hours of a retry. */
  #dropExpiredUploads(): void {
    const expired = this.#db
      .query<{ session_id: string; upload_id: string }, [number]>('SELECT session_id, upload_id FROM attachment_uploads WHERE created_at < ?')
      .all(Date.now() - uploadTimeoutMs)
    for (const { session_id, upload_id } of expired) {this.#dropUpload(session_id, upload_id)}
  }
}
