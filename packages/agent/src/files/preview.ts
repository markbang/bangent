import { isPreviewPath, previewFileLimit, previewTextLimit, previewType } from '@bangent/protocol'
import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Files the viewer never opens, such as Pi's keys in the agent directory, by absolute path. */
export type PreviewOptions = { secrets?: ReadonlyArray<string> }

async function real(path: string): Promise<string | undefined> {
  try { return await realpath(path) } catch { return undefined }
}

/** The file's absolute path when the viewer may open it: inside the root, not through a link, not a secret. */
async function resolve(root: string, path: string, { secrets = [] }: PreviewOptions): Promise<string | undefined> {
  if (!isPreviewPath(path)) {return undefined}
  const base = await real(root)
  if (!base) {return undefined}
  const absolute = join(base, path)
  if (await real(absolute) !== absolute) {return undefined}
  for (const secret of secrets) {
    if (await real(secret) === absolute) { return undefined }
  }
  return absolute
}

/** Which of `paths` the viewer can open, in their order. */
export async function previewable(root: string, paths: ReadonlyArray<string>, options: PreviewOptions = {}): Promise<Array<string>> {
  const found = await Promise.all(paths.map(async (path) => {
    const absolute = await resolve(root, path, options)
    return absolute !== undefined && (await stat(absolute).catch(() => undefined))?.isFile() === true
  }))
  return paths.filter((_, index) => found[index])
}

const missing = () => new Response('No preview for this file.', { status: 404 })

/** Always a download, never an executable document on the application's origin. A file without a known type is text unless it holds a NUL byte. */
export async function readPreview(root: string, path: string, options: PreviewOptions = {}): Promise<Response> {
  const known = previewType(path)
  try {
    const absolute = await resolve(root, path, options)
    if (!absolute) {return missing()}
    const file = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      // The deployment is Linux. Verify the opened descriptor too, in case a parent directory changed during open.
      if (process.platform === 'linux' && await realpath(`/proc/self/fd/${file.fd}`) !== absolute) {return missing()}
      const stat = await file.stat()
      if (!stat.isFile()) {return missing()}
      if (stat.size > (known ? previewFileLimit : previewTextLimit)) {return new Response('File too large to preview.', { status: 413 })}
      const bytes = new Uint8Array(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) {break}
        offset += bytesRead
      }
      const body = bytes.subarray(0, offset)
      if (!known && body.includes(0)) {return new Response('Binary file.', { status: 415 })}
      return new Response(body, { headers: {
        'content-type': known ?? 'text/plain; charset=utf-8', 'content-disposition': 'attachment', 'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cross-origin-resource-policy': 'same-origin',
      } })
    } finally { await file.close() }
  } catch { return missing() }
}
