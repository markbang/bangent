import { constants } from 'node:fs'
import { access, mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import type { FsRequest, FsResult } from './wire'

/** The image types Pi's `read` attaches, recognised by their first bytes. */
export async function imageMime(path: string): Promise<string | null> {
  const file = await open(path, 'r')
  try {
    const head = Buffer.alloc(12)
    const { bytesRead } = await file.read(head, 0, 12, 0)
    const bytes = head.subarray(0, bytesRead)
    const starts = (...sig: Array<number>) => sig.every((byte, index) => bytes[index] === byte)
    if (starts(0x89, 0x50, 0x4e, 0x47)) {return 'image/png'}
    if (starts(0xff, 0xd8, 0xff)) {return 'image/jpeg'}
    if (starts(0x47, 0x49, 0x46, 0x38)) {return 'image/gif'}
    if (starts(0x42, 0x4d)) {return 'image/bmp'}
    if (starts(0x52, 0x49, 0x46, 0x46) && bytes.subarray(8, 12).toString('latin1') === 'WEBP') {return 'image/webp'}
    return null
  } finally {
    await file.close()
  }
}

export const readLocal = (path: string): Promise<Buffer> => readFile(path)

/** The filesystem operations of the wire, on this machine's filesystem: the sandbox's own, or the server's for its private paths. */
export async function localFs<Op extends FsRequest['op']>(request: Extract<FsRequest, { op: Op }>): Promise<FsResult[Op]>
export async function localFs(request: FsRequest): Promise<FsResult[FsRequest['op']]> {
  switch (request.op) {
    case 'write':
      await writeFile(request.path, request.content, 'utf8')
      return null
    case 'mkdir':
      await mkdir(request.path, { recursive: true })
      return null
    case 'access':
      await access(request.path, request.write ? constants.R_OK | constants.W_OK : constants.R_OK)
      return null
    case 'stat':
      return { directory: (await stat(request.path)).isDirectory() }
    case 'readdir':
      return readdir(request.path)
    case 'exists':
      return access(request.path, constants.F_OK).then(
        () => true,
        () => false,
      )
    case 'mime':
      return imageMime(request.path)
  }
}
