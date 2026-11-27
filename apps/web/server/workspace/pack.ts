import { closeSync, constants, existsSync, fdatasyncSync, openSync, readdirSync, readSync, rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'

/** Where an included file's bytes live: `length` bytes at `offset` in `packs/<pack>`. Length is the entry's size. */
export type Blob = { pack: number; offset: number }

/** Files up to this size are packed; larger ones are stored one file each under `tree/` (§5.1). */
export const packLimit = 1024 * 1024

const bufferSize = 4 * 1024 * 1024

export const packsDir = (storeDir: string) => join(storeDir, 'packs')
export const packPath = (storeDir: string, pack: number) => join(packsDir(storeDir), String(pack))

/** Appends blobs to `packs/<seq>`, created on the first non-empty blob; identical content is stored once. */
export class PackWriter {
  #fd: number | undefined
  #offset = 0
  #used = 0
  readonly #buffer = Buffer.allocUnsafe(bufferSize)
  readonly #bySha = new Map<string, Blob>()

  constructor(
    readonly path: string,
    readonly seq: number,
  ) {}

  get bytes(): number {
    return this.#offset
  }

  lookup(sha256: string): Blob | undefined {
    return this.#bySha.get(sha256)
  }

  append(sha256: string, bytes: Buffer): Blob {
    if (this.#fd === undefined) this.#fd = openSync(this.path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o444)
    if (this.#used + bytes.length > bufferSize) this.#flush()
    if (bytes.length > bufferSize) writeAll(this.#fd, bytes)
    else {
      bytes.copy(this.#buffer, this.#used)
      this.#used += bytes.length
    }
    const blob = { pack: this.seq, offset: this.#offset }
    this.#offset += bytes.length
    this.#bySha.set(sha256, blob)
    return blob
  }

  /** Writes what is buffered and makes the pack's bytes durable; false when no pack was written. */
  finish(): boolean {
    if (this.#fd === undefined) return false
    this.#flush()
    fdatasyncSync(this.#fd)
    closeSync(this.#fd)
    this.#fd = undefined
    return true
  }

  /** Closes and deletes a pack that will not be committed. */
  abort(): void {
    if (this.#fd !== undefined) {
      try {
        closeSync(this.#fd)
      } catch {}
      this.#fd = undefined
    }
    rmSync(this.path, { force: true })
  }

  #flush(): void {
    if (this.#used === 0 || this.#fd === undefined) return
    writeAll(this.#fd, this.#buffer.subarray(0, this.#used))
    this.#used = 0
  }
}

function writeAll(fd: number, bytes: Buffer): void {
  let written = 0
  while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written)
}

/** Reads blobs by position, keeping one descriptor per pack open until `close`. */
export class PackReader {
  readonly #fds = new Map<number, number>()

  constructor(readonly storeDir: string) {}

  /** The blob's bytes; shorter than `length` when the pack is truncated. Throws ENOENT when the pack is gone. */
  read(blob: Blob, length: number): Buffer {
    const bytes = Buffer.allocUnsafe(length)
    if (length === 0) return bytes
    let fd = this.#fds.get(blob.pack)
    if (fd === undefined) {
      fd = openSync(packPath(this.storeDir, blob.pack), 'r')
      this.#fds.set(blob.pack, fd)
    }
    let read = 0
    while (read < length) {
      const n = readSync(fd, bytes, read, length - read, blob.offset + read)
      if (n === 0) break
      read += n
    }
    return read === length ? bytes : bytes.subarray(0, read)
  }

  close(): void {
    for (const fd of this.#fds.values()) closeSync(fd)
    this.#fds.clear()
  }
}

/** The packs a manifest's entries reference. Empty files reference no bytes, so no pack. */
export function referencedPacks(entries: readonly { size: number; blob?: Blob }[], into = new Set<number>()): Set<number> {
  for (const entry of entries) if (entry.blob && entry.size > 0) into.add(entry.blob.pack)
  return into
}

/** Deletes every pack in `storeDir/packs` that is neither referenced nor kept; returns the deleted paths. */
export function removeUnreferencedPacks(storeDir: string, referenced: ReadonlySet<number>, keep: ReadonlySet<number>): string[] {
  const dir = packsDir(storeDir)
  if (!existsSync(dir)) return []
  const removed: string[] = []
  for (const name of readdirSync(dir)) {
    const pack = /^\d+$/.test(name) ? Number(name) : undefined
    if (pack !== undefined && (referenced.has(pack) || keep.has(pack))) continue
    const path = join(dir, name)
    rmSync(path, { recursive: true, force: true })
    removed.push(path)
  }
  return removed
}
