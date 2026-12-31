import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { chunkSize, decode } from '../../relay/src/wire'
import type { VolumeRequest } from '../../relay/src/wire'
import { checkStorage, hash } from './config'
import type { Config, Share } from './config'
import { filesIn, parts } from './workspace'

export type Mount = { source: string; id: string; readOnly: boolean }
type Store = Share & { kind: 'volume' }

async function stat(path: string) {
  try { return await lstat(path) } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') { return }
    throw error
  }
}

async function directory(path: string): Promise<string> {
  const info = await stat(path)
  if (!info) { await mkdir(path, { mode: 0o700 }) }
  else if (!info.isDirectory()) { throw new Error('Unsafe volume directory') }
  return path
}

async function regular(root: string, path: string, create: boolean): Promise<string> {
  const names = parts(path)
  let here = root
  for (const name of names.slice(0, -1)) {
    here = join(here, name)
    if (create) { await directory(here) }
    else if (!(await stat(here))?.isDirectory()) { throw new Error('Missing volume directory') }
  }
  const target = join(root, path)
  const info = await stat(target)
  if (info && (!info.isFile() || info.nlink !== 1)) { throw new Error('Unsafe volume file') }
  return target
}

async function tree(source: string, target?: string, limit = Infinity): Promise<number> {
  let bytes = 0
  for await (const { path, size } of filesIn(source)) {
    bytes += size
    if (bytes > limit) { throw new Error('Volume quota exceeded') }
    if (target) {
      const dest = join(target, path)
      await mkdir(dirname(dest), { recursive: true })
      await copyFile(join(source, path), dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
    }
  }
  return bytes
}

async function live(root: string): Promise<string> {
  const path = join(root, 'live')
  const backup = join(root, 'previous')
  if (!await stat(path) && await stat(backup)) { await rename(backup, path) }
  return directory(path)
}

async function locate(share: Store, project: string) {
  const base = await directory(join(share.path, '.bangent-volumes'))
  const root = await directory(join(base, hash(project)))
  const current = await live(root)
  const uploads = await directory(join(root, 'uploads'))
  return { root, current, uploads, base }
}

async function available(share: Store, base: string, replace: string): Promise<number> {
  let free = share.quotaBytes
  for (const key of await readdir(base)) {
    if (!/^[0-9a-f]{64}$/.test(key)) { throw new Error('Unexpected volume directory') }
    const root = await directory(join(base, key))
    const current = await live(root)
    if (current !== replace) { free -= await tree(current) }
    free -= await tree(await directory(join(root, 'cold')))
    const uploads = await directory(join(root, 'uploads'))
    for await (const { path, size } of filesIn(uploads)) {
      if (join(uploads, path) !== replace) { free -= size }
    }
  }
  return free
}

export class Storage {
  #pending = Promise.resolve()

  constructor(private readonly home: string, private readonly config: Config) {}

  // A manager read can arrive during publication. Do not mistake the rename window for crash recovery.
  #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#pending.then(operation)
    this.#pending = result.then(() => {}, () => {})
    return result
  }

  #find(id: string): Share {
    const share = this.config.storage.find((item) => item.id === id)
    if (!share) { throw new Error('Unknown storage') }
    return share
  }

  async mounts(project: string, ids: Array<string>, work: string): Promise<Array<Mount>> {
    await checkStorage(this.home, this.config)
    const mounts: Array<Mount> = []
    for (const id of ids) {
      const share = this.#find(id)
      if (share.kind === 'directory') {
        mounts.push({ id, source: share.path, readOnly: true })
      } else {
        const { current } = await locate(share, project)
        const source = join(work, `volume-${id}`)
        await rm(source, { recursive: true, force: true })
        await mkdir(source, { mode: 0o700 })
        await tree(current, source, share.quotaBytes)
        mounts.push({ id, source, readOnly: false })
      }
    }
    return mounts
  }

  save(project: string, ids: Array<string>, work: string): Promise<void> {
    return this.#exclusive(() => this.#save(project, ids, work))
  }

  async #save(project: string, ids: Array<string>, work: string): Promise<void> {
    await checkStorage(this.home, this.config)
    for (const id of ids) {
      const share = this.#find(id)
      if (share.kind !== 'volume') { continue }
      const { base, current, root } = await locate(share, project)
      const free = await available(share, base, current)
      const backup = join(root, 'previous')
      const next = join(root, 'next')
      await rm(backup, { recursive: true, force: true })
      await rm(next, { recursive: true, force: true })
      await directory(next)
      try {
        // Never hand the NAS path to Docker. Publish a checked tree on the NAS filesystem.
        await tree(join(work, `volume-${id}`), next, free)
        await rename(current, backup)
        await rename(next, current)
      } finally { await rm(next, { recursive: true, force: true }) }
      await rm(backup, { recursive: true, force: true })
    }
  }

  transfer(request: VolumeRequest): Promise<Uint8Array> {
    return this.#exclusive(() => this.#transfer(request))
  }

  async #transfer(request: VolumeRequest): Promise<Uint8Array> {
    const { storage, project, path, op, offset = 0, final = true } = request
    await checkStorage(this.home, this.config)
    const share = this.#find(storage)
    if (share.kind !== 'volume' || !Number.isSafeInteger(offset) || offset < 0 || !project) { throw new Error('Invalid volume request') }
    const { current, uploads, base, root } = await locate(share, project)
    const temp = await regular(uploads, hash(path), false)
    const namespace = path.startsWith('bangent-blobs/') ? await directory(join(root, 'cold')) : current
    const target = await regular(namespace, path, op !== 'read')
    if (op === 'read') {
      const file = await open(target, 'r')
      try {
        const buffer = new Uint8Array(chunkSize)
        const { bytesRead } = await file.read(buffer, 0, chunkSize, offset)
        return buffer.subarray(0, bytesRead)
      } finally { await file.close() }
    }
    if (op === 'delete') {
      await rm(temp, { force: true })
      await rm(target, { force: true })
    } else if (op === 'write' && request.data !== undefined) {
      const data = decode(request.data)
      const length = offset + data.length
      if (offset && (await stat(temp))?.size !== offset) { throw new Error('Wrong upload offset') }
      const reclaimed = final ? (await stat(target))?.size ?? 0 : 0
      if (length > await available(share, base, temp) + reclaimed) { throw new Error('Volume quota exceeded') }
      const file = await open(temp, offset ? 'a' : 'w', 0o600)
      try { await file.writeFile(data); await file.sync() } finally { await file.close() }
      if (final) { await rename(temp, target) }
    } else { throw new Error('Invalid volume operation') }
    return new Uint8Array()
  }
}
