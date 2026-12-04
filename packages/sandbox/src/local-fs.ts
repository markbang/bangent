import { constants } from 'node:fs'
import { access, mkdir, open, readdir, stat, writeFile } from 'node:fs/promises'
import type { FsRequest, FsResult } from './wire'

/** The image types Pi's `read` attaches, recognised by their first bytes. */
export async function imageMime(path: string): Promise<string | null> {
  const info = await stat(path)
  if (!info.isFile()) {return null}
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

export const MAX_LOCAL_READ_BYTES = 32 * 1024 * 1024

function fsError(message: string, code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code })
}

export async function readLocal(path: string, maxBytes: number = MAX_LOCAL_READ_BYTES): Promise<Buffer<ArrayBuffer>> {
  const info = await stat(path)
  if (info.isDirectory()) {throw fsError(`EISDIR: illegal operation on a directory, read '${path}'`, 'EISDIR')}
  if (!info.isFile()) {throw fsError(`Cannot read non-regular file '${path}'.`, 'EINVAL')}
  if (info.size > maxBytes) {throw fsError(`File '${path}' is ${info.size} bytes, over the ${maxBytes}-byte read limit.`, 'EFBIG')}
  const file = await open(path, 'r')
  try {
    const opened = await file.stat()
    if (!opened.isFile()) {throw fsError(`Cannot read non-regular file '${path}'.`, 'EINVAL')}
    if (opened.size > maxBytes) {throw fsError(`File '${path}' is ${opened.size} bytes, over the ${maxBytes}-byte read limit.`, 'EFBIG')}
    const chunks: Array<Buffer<ArrayBuffer>> = []
    let total = 0
    const step = Math.min(64 * 1024, Math.max(1024, maxBytes + 1))
    for (;;) {
      const remaining = maxBytes - total + 1
      const buf = Buffer.allocUnsafe(Math.min(step, remaining))
      const { bytesRead } = await file.read(buf, 0, buf.length, null)
      if (bytesRead === 0) {break}
      total += bytesRead
      if (total > maxBytes) {throw fsError(`File '${path}' exceeds the ${maxBytes}-byte read limit.`, 'EFBIG')}
      chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead))
    }
    if (chunks.length === 0) {return Buffer.alloc(0)}
    const first = chunks[0]
    if (chunks.length === 1 && first) {return first}
    return Buffer.concat(chunks, total)
  } finally {
    await file.close()
  }
}

/** The filesystem operations of the wire, on this machine's filesystem: the sandbox's own, or the agent's for Pi's read-only output files. */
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
