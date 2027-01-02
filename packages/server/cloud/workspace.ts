import type { PiFiles } from '@bangent/protocol'
import { Workspace } from '@cloudflare/computer'
import { DurableObject } from 'cloudflare:workers'
import type { DirectoryEntry } from '@bangent/protocol'
import { destination, External } from './storage'
import type { Destination } from './storage'
import type { Env } from './env'

export const chunkSize = 1024 * 1024
export const maxFileSize = 16 * chunkSize
const inline = 256 * 1024
const keys = (d: Destination) => [d.kind, d.kind === 'volume' ? d.nodeId : '', d.kind === 'volume' ? d.storage : '']
const leaseTime = 5 * 60_000
export type Entry = { path: string; hash: string; size: number; executable?: boolean }
type FileRow = { path: string; hash: string; size: number; executable: number; revision: number; source: string }
type Head = { version: number; writer: string | null; expires: number }

const localDirectories = new Set(['.git', 'node_modules', '.venv', '__pycache__', '.cache'])
export function validPath(path: string) {
  return (
    !!path &&
    path.length <= 4096 &&
    !/[\\:\p{Cc}\p{Cs}]/u.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..' && !localDirectories.has(part) && part.length <= 255)
  )
}

export async function digest(data: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data.slice())).toHex()
}

function record(row: FileRow): Entry {
  const { path, hash, size } = row
  return { path, hash, size, ...(row.executable && { executable: true }) }
}

function validateTree(paths: Set<string>) {
  for (const path of paths) {
    if (!validPath(path)) {
      throw new Error('Unsafe project path')
    }
    let end = path.indexOf('/')
    while (end !== -1) {
      if (paths.has(path.slice(0, end))) {
        throw new Error('A file cannot contain another file')
      }
      end = path.indexOf('/', end + 1)
    }
  }
}

/** Blobs are immutable. Only publishing a checked manifest makes staged bytes visible. */
export class WorkspaceDO extends DurableObject<Env> {
  private readonly sql = this.ctx.storage.sql
  private readonly fs = new Workspace({ storage: this.ctx.storage }).fs
  private readonly prefix = `workspaces/${this.ctx.id.toString()}/`

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS head (id INTEGER PRIMARY KEY, version INTEGER, writer TEXT, expires INTEGER);
      INSERT OR IGNORE INTO head VALUES(1,0,NULL,0);
      CREATE TABLE IF NOT EXISTS manifest(path TEXT PRIMARY KEY, hash TEXT, size INTEGER, executable INTEGER, revision INTEGER, source TEXT);
      CREATE INDEX IF NOT EXISTS blobs ON manifest(hash);
      CREATE TABLE IF NOT EXISTS staging(path TEXT, start INTEGER, data BLOB, PRIMARY KEY(path,start));
      CREATE TABLE IF NOT EXISTS revisions(version INTEGER PRIMARY KEY, job TEXT UNIQUE, changed INTEGER, removed INTEGER, at INTEGER);
      CREATE TABLE IF NOT EXISTS unused(hash TEXT PRIMARY KEY, size INTEGER, since INTEGER);
      CREATE TABLE IF NOT EXISTS placements(hash TEXT PRIMARY KEY,kind TEXT,node TEXT,storage TEXT);
      CREATE TABLE IF NOT EXISTS retired(hash TEXT,size INTEGER,kind TEXT,node TEXT,storage TEXT,PRIMARY KEY(hash,kind,node,storage))`)
  }

  private head() {
    return this.sql.exec<Head>('SELECT * FROM head').one()
  }
  private entry(path: string) {
    return this.sql.exec<FileRow>('SELECT * FROM manifest WHERE path=?', path).toArray()[0]
  }
  private rows() {
    return this.sql.exec<FileRow>('SELECT * FROM manifest ORDER BY path').toArray()
  }
  private assertWriter(id: string, version?: number) {
    const head = this.head()
    if (!id || head.writer !== id || head.expires <= Date.now() || (version !== undefined && version !== head.version)) {
      throw new Error('Workspace lease expired or version changed')
    }
    return head.version
  }

  private async store(hash: string, data: Uint8Array) {
    if (data.length > maxFileSize || (await digest(data)) !== hash) {
      throw new Error('File is too large or digest mismatch')
    }
    if (this.sql.exec('SELECT 1 FROM manifest WHERE hash=? LIMIT 1', hash).toArray().length) {
      return
    }
    const previous = this.location(hash)
    if (previous.kind !== 'cloud') {
      this.sql.exec('INSERT OR REPLACE INTO retired VALUES (?,?,?,?,?)', hash, data.length, ...keys(previous))
      this.sql.exec('DELETE FROM placements WHERE hash=?', hash)
    }
    this.sql.exec("DELETE FROM retired WHERE hash=? AND kind='cloud'", hash)
    this.sql.exec('INSERT OR REPLACE INTO unused VALUES(?,?,?)', hash, data.length, Date.now())
    if (data.length > inline) {
      await this.env.OBJECTS.put(this.prefix + hash, data)
    } else {
      await this.fs.writeFile(`/${hash}`, data)
    }
  }

  private async bytes(row: FileRow, offset?: number) {
    const location = this.location(row.hash)
    if (location.kind !== 'cloud') {
      const bytes = await this.external().transfer(location, row.hash, row.size, 'read')
      if ((await digest(bytes)) !== row.hash) {
        throw new Error('Storage digest mismatch')
      }
      return offset === undefined ? bytes : bytes.slice(offset, offset + chunkSize)
    }
    if (row.size <= inline) {
      return new Response(await this.fs.readFile(`/${row.hash}`)).bytes()
    }
    const object = await this.env.OBJECTS.get(
      this.prefix + row.hash,
      offset === undefined ? {} : { range: { offset, length: chunkSize } },
    )
    if (!object) {
      throw new Error('Workspace blob unavailable')
    }
    return new Uint8Array(await object.arrayBuffer())
  }

  private external() {
    const name = this.ctx.id.name
    if (!name) {
      throw new Error('No project binding')
    }
    return new External(this.env, name)
  }
  private location(hash: string): Destination {
    const row = this.sql
      .exec<{ kind: string; node: string; storage: string }>('SELECT * FROM placements WHERE hash=?', hash)
      .toArray()[0]
    return row ? destination(row.kind, row.node, row.storage) : { kind: 'cloud' }
  }
  private async discard(hash: string, size: number, place: Destination) {
    if (place.kind !== 'cloud') {
      await this.external().transfer(place, hash, size, 'delete')
    } else if (size > inline) {
      await this.env.OBJECTS.delete(this.prefix + hash)
    } else {
      await this.fs.rm(`/${hash}`, { force: true })
    }
  }
  async relocate(path: string, expectedHash: string, target: Destination) {
    const file = this.entry(path)
    if (!file || file.hash !== expectedHash) {
      throw new Error('File changed')
    }
    const original = this.location(file.hash)
    if (JSON.stringify(original) === JSON.stringify(target)) {
      return
    }
    const job = crypto.randomUUID()
    this.checkout(job)
    try {
      const data = await this.bytes(file)
      if ((await digest(data)) !== file.hash) {
        throw new Error('Invalid source data')
      }
      this.assertWriter(job)
      this.sql.exec('INSERT OR REPLACE INTO retired VALUES (?,?,?,?,?)', file.hash, file.size, ...keys(target))
      if (target.kind === 'cloud') {
        if (file.size > inline) {
          await this.env.OBJECTS.put(this.prefix + file.hash, data)
        } else {
          await this.fs.writeFile(`/${file.hash}`, data)
        }
      } else {
        await this.external().transfer(target, file.hash, file.size, 'write', data)
      }
      const copy =
        target.kind !== 'cloud'
          ? await this.external().transfer(target, file.hash, file.size, 'read')
          : file.size > inline
            ? await (await this.env.OBJECTS.get(this.prefix + file.hash))?.bytes()
            : await new Response(await this.fs.readFile(`/${file.hash}`)).bytes()
      if (!copy || (await digest(copy)) !== file.hash) {
        throw new Error('Copy verification failed')
      }
      this.assertWriter(job)
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('INSERT OR REPLACE INTO retired VALUES (?,?,?,?,?)', file.hash, file.size, ...keys(original))
        this.sql.exec('DELETE FROM retired WHERE hash=? AND kind=? AND node=? AND storage=?', file.hash, ...keys(target))
        this.sql.exec('INSERT OR REPLACE INTO placements VALUES(?,?,?,?)', file.hash, ...keys(target))
      })
      // Reclaim the old location before its device can be revoked. A failed delete stays queued.
      await this.release(file.hash, file.size, original)
    } finally {
      this.abort(job)
    }
  }
  /** A bounded, consistent snapshot. Do not scan/read ordinary files, credentials, or extension code. */
  async piFiles(global: boolean, trusted: boolean): Promise<PiFiles> {
    const version = this.head().version
    const base = global ? '.pi/agent/' : '.pi/'
    const snapshot: PiFiles = { files: [], skipped: [], extensions: [] }
    let remaining = 512 * 1024
    const context = /^(?:AGENTS(?:\.override)?|CLAUDE)\.(?:md|MD)$/
    const rows = this.sql.exec<FileRow>(`SELECT * FROM manifest WHERE path GLOB '.pi/*' OR path GLOB '.agents/skills/*'
      OR path GLOB 'AGENTS.*' OR path GLOB 'CLAUDE.*' ORDER BY length(path),path`).toArray()
    for (const row of rows) {
      const { path, size, hash } = row
      const relative = path.startsWith(base) ? path.slice(base.length) : ''
      if (!global && !trusted && !context.test(path)) {continue}
      if (relative.startsWith('extensions/')) {
        if (snapshot.extensions.length < 64) {snapshot.extensions.push(path)}
        continue
      }
      if (!(context.test(global ? relative : path) || /^(?:settings\.json|(?:APPEND_)?SYSTEM\.md|prompts\/[^/]+\.md|skills\/(?:[^/]+\.md|.+\/SKILL\.md))$/.test(relative)
        || /^\.agents\/skills\/(?:[^/]+\.md|.+\/SKILL\.md)$/.test(path) || global && relative === 'web-search.json')) {continue}
      try {
        if (size > Math.min(remaining, 64 * 1024) || snapshot.files.length >= 128) {throw new Error('Limit')}
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await this.bytes(row))
        remaining -= size
        snapshot.files.push({ path, hash, text })
      } catch {
        if (snapshot.skipped.length < 64) {snapshot.skipped.push(path)}
      }
    }
    if (this.head().version !== version) {throw new Error('Resources changed')}
    return snapshot
  }
  /** Optional command-side mirror. Only public Pi resource roots, never settings, sessions or auth files. */
  async piMount() {
    const version = this.head().version
    const files = []
    let budget = 1024 * 1024
    for (const row of this.rows()) {
      if (!/^(?:\.pi\/agent\/(?:(?:skills|prompts)\/|(?:AGENTS|SYSTEM|APPEND_SYSTEM)\.md$)|\.agents\/skills\/)/.test(row.path)) {continue}
      budget -= row.size + row.path.length
      if (budget < 0 || files.length >= 256) {throw new Error('Pi Home exceeds command mount limits')}
      files.push({ path: row.path, data: (await this.bytes(row)).toBase64(), executable: !!row.executable })
    }
    if (this.head().version !== version) {throw new Error('Home changed')}
    return files
  }
  manifest() {
    return {
      version: this.head().version,
      files: this.rows().map((row) => ({ ...record(row), location: this.location(row.hash) })),
    }
  }
  async read(path: string) {
    const row = this.entry(path)
    if (!row) {
      throw new Error('File not found')
    }
    return this.bytes(row)
  }

  list(dir: string): Array<DirectoryEntry> {
    const prefix = dir && dir !== '.' ? dir.replace(/\/$/, '') + '/' : ''
    const entries = new Map<string, DirectoryEntry>()
    for (const path of this.files()) {
      if (!path.startsWith(prefix)) {
        continue
      }
      const child = path.slice(prefix.length)
      const name = child.split('/')[0]
      entries.set(name, { name, kind: child === name ? 'file' : 'folder' })
    }
    return [...entries.values()]
  }

  files(query = '') {
    const search = query.toLowerCase()
    return this.sql
      .exec<{ path: string }>('SELECT path FROM manifest ORDER BY path')
      .toArray()
      .map((row) => row.path)
      .filter((path) => path.toLowerCase().includes(search))
  }

  async grep(pattern: string, path = '') {
    if (!pattern) {
      throw new Error('Provide a literal search string')
    }
    const hits: Array<string> = []
    const prefix = path === '.' ? '' : path.replace(/\/$/, '')
    for (const row of this.rows()) {
      if (prefix && row.path !== prefix && !row.path.startsWith(prefix + '/')) {
        continue
      }
      if (row.size > inline) {
        continue
      }
      const data = await this.bytes(row)
      if (data.includes(0)) {
        continue
      }
      const lines = new TextDecoder().decode(data).split('\n')
      for (const [i, line] of lines.entries()) {
        if (line.includes(pattern)) {
          hits.push(`${row.path}:${i + 1}:${line.slice(0, 400)}`)
        }
        if (hits.length === 100) {
          return hits.join('\n')
        }
      }
    }
    return hits.join('\n')
  }

  status() {
    const { version, writer, expires } = this.head()
    const usage = this.sql
      .exec<{
        files: number
        bytes: number
        large: number
      }>('SELECT count(*) files, coalesce(sum(size),0) bytes, coalesce(sum(size) FILTER(WHERE size>?),0) large FROM manifest', inline)
      .one()
    const tiers = this.sql
      .exec<{ kind: string; node: string; storage: string; bytes: number }>(
        `SELECT coalesce(p.kind,'cloud') kind,coalesce(node,'') node,coalesce(storage,'') storage,sum(m.size) bytes
      FROM manifest m LEFT JOIN placements p ON p.hash=m.hash GROUP BY 1,2,3`,
      )
      .toArray()
    return {
      ...usage,
      tiers,
      version,
      stored: this.sql.databaseSize,
      busy: !!writer && expires > Date.now(),
      revisions: this.sql.exec('SELECT version,changed,removed,at FROM revisions ORDER BY version DESC LIMIT 20').toArray(),
    }
  }

  recent() {
    return this.sql
      .exec<{
        path: string
        source: string
      }>("SELECT path,source FROM manifest WHERE source != '' ORDER BY revision DESC LIMIT 40")
      .toArray()
  }

  checkout(jobId: string) {
    const { version, writer, expires } = this.head()
    if (!jobId || jobId.length > 512 || (writer && writer !== jobId && expires > Date.now())) {
      throw new Error('Workspace busy')
    }
    if (this.sql.exec('SELECT 1 FROM revisions WHERE job=?', jobId).toArray().length) {
      throw new Error('Job already committed')
    }
    if (writer !== jobId || expires <= Date.now()) {
      this.sql.exec('DELETE FROM staging')
    }
    this.sql.exec('UPDATE head SET writer=?,expires=?', jobId, Date.now() + leaseTime)
    this.schedule()
    return { version, files: this.rows().map(record) }
  }

  renew(jobId: string) {
    this.assertWriter(jobId)
    this.sql.exec('UPDATE head SET expires=?', Date.now() + leaseTime)
  }

  abort(jobId: string) {
    if (jobId !== this.head().writer) {
      return
    }
    this.sql.exec('UPDATE head SET writer=NULL,expires=0; DELETE FROM staging')
  }

  async readChunk(jobId: string, path: string, offset: number) {
    this.assertWriter(jobId)
    const row = this.entry(path)
    if (!row || !Number.isInteger(offset) || offset < 0 || offset > row.size) {
      throw new Error('Invalid file offset')
    }
    if (offset === row.size) {
      return new Uint8Array()
    }
    if (row.size <= inline) {
      return (await this.bytes(row)).slice(offset)
    }
    return this.bytes(row, offset)
  }

  stage(jobId: string, path: string, offset: number, data: Uint8Array) {
    this.assertWriter(jobId)
    if (
      !validPath(path) ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      data.length > chunkSize ||
      offset + data.length > maxFileSize
    ) {
      throw new Error('Invalid workspace chunk')
    }
    this.sql.exec('INSERT OR REPLACE INTO staging VALUES(?,?,?)', path, offset, data)
  }

  private staged(file: Entry) {
    if (!Number.isInteger(file.size) || file.size < 0 || file.size > maxFileSize) {
      throw new Error('Invalid file size')
    }
    const bytes = new Uint8Array(file.size)
    let offset = 0
    for (const row of this.sql.exec<{ start: number; data: ArrayBuffer }>(
      'SELECT start,data FROM staging WHERE path=? ORDER BY start',
      file.path,
    )) {
      if (row.start !== offset) {
        throw new Error('Missing file chunk')
      }
      bytes.set(new Uint8Array(row.data), offset)
      offset += row.data.byteLength
    }
    if (offset !== file.size) {
      throw new Error('Incomplete file')
    }
    return bytes
  }

  private publish(job: string, base: number, changed: Array<Entry>, removed: Array<string>, source: string) {
    return this.ctx.storage.transactionSync(() => {
      this.assertWriter(job, base)
      const next = base + 1
      const paths = new Set(this.files())
      for (const path of removed) {
        paths.delete(path)
      }
      for (const item of changed) {
        paths.add(item.path)
      }
      validateTree(paths)
      for (const path of [...removed, ...changed.map((file) => file.path)]) {
        this.sql.exec('INSERT OR IGNORE INTO unused SELECT hash,size,? FROM manifest WHERE path=?', Date.now(), path)
        this.sql.exec('DELETE FROM manifest WHERE path=?', path)
      }
      for (const file of changed) {
        this.sql.exec(
          'INSERT INTO manifest VALUES(?,?,?,?,?,?)',
          file.path,
          file.hash,
          file.size,
          Number(!!file.executable),
          next,
          source,
        )
        this.sql.exec('DELETE FROM unused WHERE hash=?', file.hash)
      }
      this.sql.exec('INSERT INTO revisions VALUES(?,?,?,?,?)', next, job, changed.length, removed.length, Date.now())
      this.sql.exec('UPDATE head SET version=?', next)
      this.abort(job)
      return next
    })
  }

  async commit(jobId: string, version: number, changes: Array<Entry>, removed: Array<string>) {
    const done = this.sql.exec<{ version: number }>('SELECT version FROM revisions WHERE job=?', jobId).toArray()[0]
    if (done) {
      return done.version
    }
    this.assertWriter(jobId, version)
    for (const file of changes) {
      this.assertWriter(jobId, version)
      await this.store(file.hash, this.staged(file))
    }
    return this.publish(jobId, version, changes, removed, jobId.split('/')[0])
  }

  async write(path: string, data: Uint8Array, sessionId: string, expectedHash?: string, executable?: boolean) {
    if (!validPath(path)) {
      throw new Error('Invalid project path')
    }
    const current = this.entry(path)
    if (expectedHash !== undefined && expectedHash !== (current?.hash ?? '')) {
      throw new Error('File changed; read again before editing')
    }
    const id = crypto.randomUUID()
    const { version } = this.checkout(id)
    try {
      const hash = await digest(data)
      await this.store(hash, data)
      this.publish(
        id,
        version,
        [{ path, hash, size: data.length, executable: executable ?? !!current?.executable }],
        [],
        sessionId,
      )
    } finally {
      this.abort(id)
    }
  }

  remove(path: string, hash: string) {
    const job = crypto.randomUUID()
    if (!hash || this.entry(path)?.hash !== hash) {
      throw new Error('File changed')
    }
    const { version } = this.checkout(job)
    try {
      this.publish(job, version, [], [path], '')
    } finally {
      this.abort(job)
    }
  }

  async purge() {
    if (this.status().busy) {
      throw new Error('Workspace busy')
    }
    await this.ctx.blockConcurrencyWhile(async () => {
      for (const row of this.sql
        .exec<{ hash: string; size: number }>('SELECT hash,size FROM manifest UNION SELECT hash,size FROM unused')
        .toArray()) {
        await this.discard(row.hash, row.size, this.location(row.hash))
      }
      await this.cleanRetired()
      await this.ctx.storage.deleteAll()
    })
  }
  private async release(hash: string, size: number, place: Destination) {
    try {
      await this.discard(hash, size, place)
    } catch {
      return
    }
    this.sql.exec('DELETE FROM retired WHERE hash=? AND kind=? AND node=? AND storage=?', hash, ...keys(place))
  }
  private async cleanRetired() {
    const rows = this.sql
      .exec<{ hash: string; size: number; kind: string; node: string; storage: string }>('SELECT * FROM retired')
      .toArray()
    for (const row of rows) {
      if (this.head().writer) {
        return
      }
      await this.ctx.blockConcurrencyWhile(() => this.release(row.hash, row.size, destination(row.kind, row.node, row.storage)))
    }
  }
  private schedule() {
    this.ctx.waitUntil(
      this.ctx.storage
        .getAlarm()
        .then((at) => (at === null ? this.ctx.storage.setAlarm(Date.now() + leaseTime + 5000) : undefined)),
    )
  }

  async alarm() {
    const head = this.head()
    if (head.writer && head.expires <= Date.now()) {
      this.abort(head.writer)
    }
    if (this.head().writer) {
      this.schedule()
      return
    }
    const trash = this.sql
      .exec<{ hash: string; size: number }>('SELECT hash,size FROM unused WHERE since<? LIMIT 50', Date.now() - leaseTime)
      .toArray()
    for (const { hash, size } of trash) {
      if (this.head().writer) {
        break
      }
      if (!this.sql.exec('SELECT 1 FROM manifest WHERE hash=? LIMIT 1', hash).toArray().length) {
        const place = this.location(hash)
        this.sql.exec('INSERT OR REPLACE INTO retired VALUES (?,?,?,?,?)', hash, size, ...keys(place))
        this.sql.exec('DELETE FROM placements WHERE hash=?', hash)
      }
      this.sql.exec('DELETE FROM unused WHERE hash=?', hash)
    }
    await this.cleanRetired()
    if (this.sql.exec('SELECT 1 FROM unused LIMIT 1').toArray().length) {
      this.schedule()
    } else if (this.sql.exec('SELECT 1 FROM retired LIMIT 1').toArray().length) {
      await this.ctx.storage.setAlarm(Date.now() + 3_600_000)
    }
  }
}
