import { maxAttachmentBytes } from '@bangent/protocol'
import type { Database } from 'bun:sqlite'
import { lstatSync, mkdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { openDatabase } from '../db/database'

export const MAX_ATTACHMENT_BYTES = maxAttachmentBytes

const sessionIdPattern = /^[A-Za-z0-9_-]{1,80}$/
const attachmentIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const mediaTypePattern = /^[A-Za-z0-9!#$&^_.+-]{1,127}\/[A-Za-z0-9!#$&^_.+-]{1,127}$/
const fallbackMediaType = 'application/octet-stream'

/** This file's directory is `packages/server/src/attachments`, so the repository root is four levels up. */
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

export class InvalidAttachmentIdError extends Error {}

export type AttachmentInput = { sessionId: string; filename: string; mediaType: string; data: Uint8Array; size?: number }

export type Attachment = { id: string; sessionId: string; filename: string; mediaType: string; size: number; createdAt: number }

export type StoredAttachment = Attachment & { path: string }

export type AttachmentStoreOptions = { path?: string; root: string }

type AttachmentRow = { attachment_id: string; session_id: string; filename: string; media_type: string; size: number; created_at: number }

/** The basename of a client-supplied name, without control characters; never used in a path. */
export function sanitizeFilename(name: string): string {
  const clean = basename(name.replace(/\\/g, '/'))
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
  return clean === '' || clean === '.' || clean === '..' ? 'attachment' : clean.slice(0, 255)
}

const sanitizeMediaType = (mediaType: string) => {
  const clean = mediaType.split(';')[0]!.trim().toLowerCase()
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

  save({ sessionId, filename, mediaType, data, size }: AttachmentInput): Attachment {
    assertSessionId(sessionId)
    if (data.byteLength > MAX_ATTACHMENT_BYTES || (size ?? 0) > MAX_ATTACHMENT_BYTES) {
      throw new AttachmentTooLargeError(Math.max(data.byteLength, size ?? 0))
    }
    const known = this.#db.query('SELECT 1 FROM sessions WHERE session_id = ?').get(sessionId)
    if (!known) throw new UnknownAttachmentSessionError(sessionId)

    const dir = this.#sessionDir(sessionId)
    mkdirSync(dir, { recursive: true })
    if (!isRealDirectory(dir)) throw new Error(`Attachment directory ${dir} is not a plain directory.`)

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

  /** The attachment when it belongs to `sessionId` and its file is a regular file inside that session's directory. */
  get(sessionId: string, attachmentId: string): StoredAttachment | undefined {
    if (!sessionIdPattern.test(sessionId) || !attachmentIdPattern.test(attachmentId)) return undefined
    const row = this.#db
      .query<AttachmentRow, [string, string]>(
        'SELECT attachment_id, session_id, filename, media_type, size, created_at FROM attachments WHERE attachment_id = ? AND session_id = ?',
      )
      .get(attachmentId, sessionId)
    if (!row) return undefined
    const dir = this.#sessionDir(sessionId)
    const path = join(dir, attachmentId)
    if (!path.startsWith(dir + sep) || !isRealDirectory(dir)) return undefined
    try {
      if (!lstatSync(path).isFile()) return undefined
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
    rmSync(this.#sessionDir(sessionId), { recursive: true, force: true })
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#db.close()
  }

  #sessionDir(sessionId: string): string {
    return join(this.#root, sessionId)
  }
}
