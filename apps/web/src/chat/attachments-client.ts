import { apiFetch } from '../api-fetch'

export const maxAttachmentBytes = 10 * 1024 * 1024

export type AttachmentReference = { id: string; filename: string; mediaType: string; size: number; url: string }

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
  const body = new FormData()
  body.append('file', file, file.name)
  const response = await apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/attachments`, { method: 'POST', body })
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
    const code = error?.error?.code ?? (response.status === 413 ? 'attachment-too-large' : 'unknown')
    const detail =
      response.status === 413
        ? (oversizeMessage(file) ?? `${file.name} is larger than the ${maxAttachmentBytes / (1024 * 1024)} MB limit.`)
        : `Uploading ${file.name} failed: ${error?.error?.message ?? `the server answered ${response.status}`}`
    throw new AttachmentUploadError(response.status, code, detail)
  }
  return ((await response.json()) as { attachment: AttachmentReference }).attachment
}
