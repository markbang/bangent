import { previewFileLimit, previewType } from '@bangent/protocol'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'

/** Always a download, never an executable document on the application's origin. */
export async function readPreview(root: string, path: string): Promise<Response> {
  const type = previewType(path)
  const missing = () => new Response('No preview for this file.', { status: 404 })
  if (!type) return missing()
  try {
    const absolute = join(await realpath(root), path)
    if (await realpath(absolute) !== absolute) return missing()
    const file = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      // The deployment is Linux. Verify the opened descriptor too, in case a parent directory changed during open.
      if (process.platform === 'linux' && await realpath(`/proc/self/fd/${file.fd}`) !== absolute) return missing()
      const stat = await file.stat()
      if (!stat.isFile()) return missing()
      if (stat.size > previewFileLimit) return new Response('File too large to preview.', { status: 413 })
      const bytes = new Uint8Array(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      return new Response(bytes.subarray(0, offset), { headers: {
        'content-type': type, 'content-disposition': 'attachment', 'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cross-origin-resource-policy': 'same-origin',
      } })
    } finally { await file.close() }
  } catch { return missing() }
}
