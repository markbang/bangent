import { ApiError, type AttachmentReference, maxAttachmentBytes } from '@bangent/sdk'
import { api } from '../api'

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
export function oversizeMessage(file: { name: string; size: number }): string | undefined {
  if (file.size <= maxAttachmentBytes) return undefined
  return `${file.name} is ${formatMegabytes(file.size)}; the maximum is ${maxAttachmentBytes / (1024 * 1024)} MB.`
}

export async function uploadAttachment(sessionId: string, file: File): Promise<AttachmentReference> {
  try {
    return await api.attachments.upload(sessionId, file, file.name)
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    const code = error.body ? error.code : error.status === 413 ? 'attachment-too-large' : 'unknown'
    const detail =
      error.status === 413
        ? (oversizeMessage(file) ?? `${file.name} is larger than the ${maxAttachmentBytes / (1024 * 1024)} MB limit.`)
        : `Uploading ${file.name} failed: ${error.body?.error.message ?? `the server answered ${error.status}`}`
    throw new AttachmentUploadError(error.status, code, detail)
  }
}
