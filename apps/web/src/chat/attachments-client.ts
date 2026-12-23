import { ApiError, maxAttachmentBytes, maxAttachmentChunkBytes } from '@bangent/sdk';
import type { AttachmentReference } from '@bangent/sdk';
import { api } from '../api'
import { actionSignal } from '../api-fetch'
import { translator } from '../i18n/translate'
import type { Translate } from '../i18n/translate'

export { maxAttachmentBytes }
export type { AttachmentReference }

export class AttachmentUploadError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export const formatMegabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`

/** The error to show for a file over the limit, or undefined when it fits. */
export function oversizeMessage(file: { name: string; size: number }, t: Translate = translator('en')): string | undefined {
  if (file.size <= maxAttachmentBytes) {return undefined}
  return t('session.fileTooLarge', { name: file.name, size: formatMegabytes(file.size), max: maxAttachmentBytes / (1024 * 1024) })
}

/** Sends a chunk again this many times: a phone that loses signal mid-file still finishes the upload. */
const chunkAttempts = 5

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

/** A refused chunk (a 4xx the server will answer the same way again) is not worth retrying; a lost connection is. */
const worthRetrying = (error: unknown) => (error instanceof ApiError ? error.status >= 500 || error.status === 409 || error.status === 429 : true)

/**
 * Uploads `file` in chunks, resuming from wherever the server stopped. A dropped connection costs one chunk: the server's
 * offset is the truth, and a chunk it already has is answered, not written twice.
 */
export async function uploadAttachment(sessionId: string, file: File, t: Translate = translator('en')): Promise<AttachmentReference> {
  const signal = actionSignal()
  try {
    signal.throwIfAborted()
    const { upload, attachment: done } = await api.attachments.begin(sessionId, {
      filename: file.name.trim() || 'attachment',
      mediaType: file.type || 'application/octet-stream',
      size: file.size,
    })
    if (done) {return done}

    let offset = upload.offset
    let failures = 0
    for (;;) {
      const end = Math.min(offset + maxAttachmentChunkBytes, upload.size)
      const chunk = new Uint8Array(await file.slice(offset, end).arrayBuffer())
      signal.throwIfAborted()
      try {
        const answer = await api.attachments.append(sessionId, upload.id, chunk, offset)
        if (answer.attachment) {return answer.attachment}
        offset = answer.offset
        failures = 0
      } catch (error) {
        if (!worthRetrying(error) || ++failures > chunkAttempts) {throw error}
        await pause(Math.min(200 * 2 ** failures, 4000))
        signal.throwIfAborted()
        // The server's offset is the truth. An upload that is gone (404) or already full on disk may have finished with the reply
        // lost: keep the current offset so the last non-empty chunk goes again and the server answers with the attachment.
        const serverOffset = (await api.attachments.uploadState(sessionId, upload.id).catch(() => undefined))?.offset
        if (serverOffset !== undefined && serverOffset < upload.size) {offset = serverOffset}
      }
    }
  } catch (error) {
    if (!(error instanceof ApiError)) {throw error}
    const code = error.body ? error.code : error.status === 413 ? 'attachment-too-large' : 'unknown'
    const detail =
      error.status === 413
        ? (oversizeMessage(file, t) ?? t('session.fileOverLimit', { name: file.name, max: maxAttachmentBytes / (1024 * 1024) }))
        : t('session.uploadFailed', { name: file.name, error: error.body?.error.message ?? t('session.serverAnswered', { status: error.status }) })
    throw new AttachmentUploadError(error.status, code, detail)
  }
}
