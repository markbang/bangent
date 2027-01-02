import { chmod, copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, join } from 'node:path'
import { batchBytes, batchFiles, chunkSize, decode, encode } from '../../relay/src/wire'
import type { Entry, Operation, Upload } from '../../relay/src/wire'
import { hash } from './config'

export type Exchange = (request: Operation) => Promise<string | undefined>
const maxBytes = 16 * chunkSize
const dependencies = new Set(['node_modules', '.venv', '__pycache__', '.cache'])
const local = new Set(['.git', ...dependencies])

export function parts(path: string): Array<string> {
  if (!path || path.length > 4096 || path.includes('\\') || path.includes(':') || /\p{Cc}/u.test(path)) {
    throw new Error('Invalid relative path')
  }
  const names = path.split('/')
  if (names.some((name) => !name || name.length > 255 || name === '.' || name === '..')) { throw new Error('Invalid relative path') }
  return names
}

export async function* filesIn(root: string, skipCaches = false, prefix = ''): AsyncGenerator<{ path: string; size: number; mode: number }> {
  for (const name of await readdir(join(root, prefix))) {
    const path = prefix + name
    parts(path)
    const stat = await lstat(join(root, path))
    if (skipCaches && local.has(name)) { continue }
    if (stat.isDirectory()) {
      yield* filesIn(root, skipCaches, `${path}/`)
    } else if (stat.isFile() && stat.nlink === 1) {
      yield { path, size: stat.size, mode: stat.mode }
    } else { throw new Error('Only regular files are supported') }
  }
}

async function* batches<T extends { path: string; size: number }>(files: AsyncIterable<T>, enabled: boolean) {
  let pending: Array<T> = []
  let remaining = batchBytes
  for await (const file of files) {
    const cost = file.size + 3 * file.path.length
    if (!enabled || cost > batchBytes) { yield [file]; continue }
    if (pending.length === batchFiles || remaining < cost) {
      yield pending
      pending = []
      remaining = batchBytes
    }
    pending.push(file)
    remaining -= cost
  }
  if (pending.length) { yield pending }
}

async function download(file: Entry, exchange: Exchange): Promise<Uint8Array> {
  const data = new Uint8Array(file.size)
  let offset = 0
  while (offset < data.length) {
    const chunk = decode(await exchange({ type: 'read', path: file.path, offset }) ?? '')
    if (!chunk.byteLength) { throw new Error('Truncated download') }
    data.set(chunk, offset)
    offset += chunk.byteLength
  }
  return data
}

async function* missing(blobs: string, files: Array<Entry>) {
  const seen = new Set<string>()
  for (const file of files) {
    if (parts(file.path).some(name => local.has(name)) || !Number.isSafeInteger(file.size) || file.size < 0
      || file.size > maxBytes || !/^[a-f0-9]{64}$/.test(file.hash)) { throw new Error('Unsupported cloud file') }
    if (seen.has(file.hash)) { continue }
    seen.add(file.hash)
    const blob = join(blobs, file.hash)
    if (!await Bun.file(blob).exists() || hash(await readFile(blob)) !== file.hash) { yield file }
  }
}

async function fetchBlobs(blobs: string, files: Array<Entry>, exchange: Exchange) {
  let chunks: Array<unknown> = [null]
  if (files.length > 1) {
    const reply: unknown = JSON.parse(await exchange({ type: 'readBatch', paths: files.map(file => file.path) }) ?? '')
    if (!Array.isArray(reply) || reply.length !== files.length) { throw new Error('Incomplete batch') }
    chunks = reply
  }
  for (const [i, file] of files.entries()) {
    const chunk = chunks[i]
    if (chunk !== null && typeof chunk !== 'string') { throw new Error('Invalid batch response') }
    const data = chunk === null ? await download(file, exchange) : decode(chunk)
    if (data.length !== file.size || hash(data) !== file.hash) { throw new Error('Download checksum mismatch') }
    await writeFile(join(blobs, file.hash), data)
  }
}

// Move only opaque dependency directories, never follow their links or recreate deleted cloud parents.
async function reuseDependencies(previous: string, incoming: string): Promise<void> {
  const dirs = new Set((await readdir(incoming, { withFileTypes: true })).filter((item) => item.isDirectory()).map((item) => item.name))
  for (const item of await readdir(previous, { withFileTypes: true })) {
    if (!item.isDirectory()) { continue }
    const from = join(previous, item.name)
    const to = join(incoming, item.name)
    if (dependencies.has(item.name)) { await rename(from, to) }
    else if (dirs.has(item.name)) { await reuseDependencies(from, to) }
  }
}

// Blobs are never mounted or hardlinked. Materializing from a fresh manifest also handles file ↔ directory renames.
export async function checkout(root: string, files: Array<Entry>, exchange: Exchange, batch = false): Promise<void> {
  const blobs = join(root, 'blobs')
  const work = join(root, 'incoming')
  const previous = join(root, 'workspace')
  await mkdir(blobs, { recursive: true })
  await mkdir(previous, { recursive: true })
  await rm(work, { recursive: true, force: true })
  await mkdir(work)
  for await (const group of batches(missing(blobs, files), batch)) {
    await fetchBlobs(blobs, group, exchange)
  }
  const created = new Set<string>()
  for (const file of files) {
    const target = join(work, file.path)
    if (created.has(target)) { throw new Error('Duplicate path') }
    created.add(target)
    const blob = join(blobs, file.hash)
    if (Bun.file(blob).size !== file.size) { throw new Error('Wrong size') }
    await mkdir(dirname(target), { recursive: true })
    await copyFile(blob, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    await chmod(target, file.executable ? 0o755 : 0o644)
  }
  await reuseDependencies(previous, work)
  await rm(previous, { recursive: true, force: true })
  await rename(work, previous)
}

export async function publish(root: string, files: Array<Entry>, exchange: Exchange, batch = false): Promise<{ changes: Array<Entry>; removed: Array<string> }> {
  const before = new Map(files.map((file) => [file.path, file]))
  const changes: Array<Entry> = []
  const work = join(root, 'workspace')
  const blobs = join(root, 'blobs')
  const keep = new Set<string>()
  for await (const group of batches(filesIn(work, true), batch)) {
    const uploads: Array<Upload> = []
    for (const { path, size, mode } of group) {
      if (size > maxBytes) { throw new Error('File exceeds 16 MiB') }
      const old = before.get(path)
      const data = await readFile(join(work, path))
      if (size !== data.length) { throw new Error('File changed during sync') }
      const entry = { path, size, executable: !!(mode & 0o111), hash: hash(data) }
      before.delete(path)
      keep.add(entry.hash)
      if (old && old.hash === entry.hash && !!old.executable === entry.executable) { continue }
      changes.push(entry)
      if (group.length > 1) {
        uploads.push({ path, data: encode(data) })
      } else {
        for (let offset = 0; offset < size || offset === 0; offset += chunkSize) {
          await exchange({ type: 'stage', path, offset, data: encode(data.subarray(offset, offset + chunkSize)) })
        }
      }
      const temp = join(blobs, 'partial')
      await writeFile(temp, data)
      await rename(temp, join(blobs, entry.hash))
    }
    if (uploads.length) { await exchange({ type: 'stageBatch', files: uploads }) }
  }
  for (const name of await readdir(blobs)) {
    if (!keep.has(name)) { await rm(join(blobs, name)) }
  }
  return { changes, removed: Array.from(before.keys()) }
}
