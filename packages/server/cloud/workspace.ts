import type { PiFiles } from '@bangent/protocol'
import { Workspace } from '@cloudflare/computer'
import { DurableObject } from 'cloudflare:workers'
import { isPreviewPath } from '@bangent/protocol'
import type { DirectoryEntry } from '@bangent/protocol'
import { batchBytes, batchFiles } from '../../relay/src/wire'
import type { Upload } from '../../relay/src/wire'
import { advance, checkout, ManifestCache, same } from './manifest-cache'
import type { Change, Checkout } from './manifest-cache'
import { initializeUsage, inline, keys, usage, UsageDelta } from './workspace-usage'
import { destination, External } from './storage'
import type { Destination } from './storage'
import type { Env } from './env'

export const chunkSize = 1024 * 1024
export const maxFileSize = 16 * chunkSize
const leaseTime = 5 * 60_000
const homeBatch = 16

// Keep small project blobs in the manifest transaction. Larger commits spill to
// the same recoverable orphan queue used for asynchronous object storage.
class LocalWrites {
  private remaining = 4 * chunkSize
  private blobs = new Map<string, Uint8Array>()

  add(hash: string, data: Uint8Array) {
    if (this.blobs.has(hash)) {return true}
    if (data.length > this.remaining) {return false}
    this.remaining -= data.length
    this.blobs.set(hash, data)
    return true
  }

  publish(sql: SqlStorage) {
    for (const [hash, data] of this.blobs) {
      sql.exec("DELETE FROM retired WHERE hash=? AND kind='cloud'", hash)
      sql.exec('INSERT OR IGNORE INTO local_blobs VALUES(?,?)', hash, data)
    }
  }
}

export type Entry = { path: string; hash: string; size: number; executable?: boolean }
type FileRow = { path: string; hash: string; size: number; executable: number }
type Placement = { kind: string | null; node: string | null; storage: string | null }
type Located = FileRow & Placement
const located = `SELECT m.path,m.hash,m.size,m.executable,p.kind,p.node,p.storage
  FROM manifest m LEFT JOIN placements p ON p.hash=m.hash`
const place = (row: Placement): Destination => (row.kind ? destination(row.kind, row.node, row.storage) : { kind: 'cloud' })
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

function validateBatch(files: unknown): asserts files is Array<Upload> {
  if (!Array.isArray(files) || !files.length || files.length > batchFiles || !files.every((file: unknown) =>
    !!file && typeof file === 'object' && 'path' in file && typeof file.path === 'string' && validPath(file.path) &&
    'data' in file && typeof file.data === 'string')) {
    throw new Error('Invalid workspace batch')
  }
}

function validateAddition(sql: SqlStorage, path: string) {
  // Bind code-point offsets rather than a quadratic list of path strings.
  const ends = []
  let offset = 0
  for (const char of path) {
    if (char === '/') {
      ends.push(offset)
    }
    offset++
  }
  // In BINARY order the entire subtree is [path + '/', path + '0').
  if (
    (ends.length &&
      sql
        .exec(
          'SELECT 1 FROM manifest WHERE path IN (SELECT substr(?,1,value) FROM json_each(?)) LIMIT 1',
          path,
          JSON.stringify(ends),
        )
        .toArray().length) ||
    sql.exec('SELECT 1 FROM manifest WHERE path>=? AND path<? LIMIT 1', path + '/', path + '0').toArray().length
  ) {
    throw new Error('A file cannot contain another file')
  }
}

/** Blobs are immutable. Only publishing a checked manifest makes staged bytes visible. */
export class WorkspaceDO extends DurableObject<Env> {
  private cache = new ManifestCache()
  private home: boolean
  private readonly sql = this.ctx.storage.sql
  private readonly legacy = new Workspace({ storage: this.ctx.storage })
  private readonly prefix = `workspaces/${this.ctx.id.toString()}/`

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS head (id INTEGER PRIMARY KEY, version INTEGER, writer TEXT, expires INTEGER);
      INSERT OR IGNORE INTO head VALUES(1,0,NULL,0);
      CREATE TABLE IF NOT EXISTS manifest(path TEXT PRIMARY KEY, hash TEXT, size INTEGER, executable INTEGER, revision INTEGER, source TEXT);
      CREATE INDEX IF NOT EXISTS blobs ON manifest(hash);
      CREATE INDEX IF NOT EXISTS recent_edits ON manifest(revision DESC) WHERE source != '';
      CREATE TABLE IF NOT EXISTS local_blobs(hash TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS staging(path TEXT, start INTEGER, data BLOB, PRIMARY KEY(path,start));
      CREATE TABLE IF NOT EXISTS revisions(version INTEGER PRIMARY KEY, job TEXT UNIQUE, changed INTEGER, removed INTEGER, at INTEGER);
      CREATE TABLE IF NOT EXISTS unused(hash TEXT PRIMARY KEY, size INTEGER, since INTEGER);
      CREATE TABLE IF NOT EXISTS home_r2(id INTEGER PRIMARY KEY, version INTEGER, cursor TEXT);
      CREATE TABLE IF NOT EXISTS placements(hash TEXT PRIMARY KEY,kind TEXT,node TEXT,storage TEXT);
      CREATE TABLE IF NOT EXISTS retired(hash TEXT,size INTEGER,kind TEXT,node TEXT,storage TEXT,PRIMARY KEY(hash,kind,node,storage))`)
    this.ctx.storage.transactionSync(() => initializeUsage(this.sql))
    const policy = this.sql.exec<{ version: number }>('SELECT version FROM home_r2 WHERE id=1').toArray()[0]
    this.home = !!policy
    // A rollback can publish new inline files without advancing the Home watermark.
    if (policy && policy.version !== this.head().version) {
      this.sql.exec("UPDATE home_r2 SET version=(SELECT version FROM head), cursor='' WHERE id=1")
      ctx.waitUntil(ctx.storage.setAlarm(Date.now() + 1000))
    }
  }

  /** Internal RPC from Computer. A null cursor means complete, not disabled. */
  async enableHomeR2() {
    if (!this.home) {
      const { version, writer } = this.head()
      const migrate = writer || this.sql.exec('SELECT 1 FROM manifest LIMIT 1').toArray().length
      this.sql.exec('INSERT INTO home_r2 VALUES(1,?,?)', version, migrate ? '' : null)
      this.home = true
    }
    if (this.sql.exec('SELECT 1 FROM home_r2 WHERE cursor IS NOT NULL').toArray().length) {
      await this.ctx.storage.setAlarm(Date.now() + 1000)
    }
  }

  private putObject(hash: string, data: Uint8Array) {
    return this.env.OBJECTS.put(this.prefix + hash, data, { sha256: hash })
  }

  private async writeCloud(hash: string, data: Uint8Array) {
    // Home is published only after R2 succeeds. Keep small files local too so
    // loading instructions and skills does not need a bucket GET per file.
    if (this.home || data.length > inline) {
      await this.putObject(hash, data)
    }
    if (data.length <= inline) {
      this.sql.exec('INSERT OR REPLACE INTO local_blobs VALUES(?,?)', hash, data)
    }
  }

  private head() {
    return this.sql.exec<Head>('SELECT * FROM head').one()
  }
  private entry(path: string) {
    return this.sql.exec<FileRow>('SELECT * FROM manifest WHERE path=?', path).toArray()[0]
  }
  private *rows() {
    for (const row of this.sql.exec<FileRow>('SELECT path,hash,size,executable FROM manifest ORDER BY path')) {
      yield record(row)
    }
  }
  private full() {
    return [...this.cache.entries(() => this.rows())]
  }
  private assertWriter(id: string, version?: number) {
    const head = this.head()
    if (!id || head.writer !== id || head.expires <= Date.now() || (version !== undefined && version !== head.version)) {
      throw new Error('Workspace lease expired or version changed')
    }
    return head.version
  }

  private async store(hash: string, data: Uint8Array, local: LocalWrites) {
    if (data.length > maxFileSize || (await digest(data)) !== hash) {
      throw new Error('File is too large or digest mismatch')
    }
    if (this.sql.exec('SELECT 1 FROM manifest WHERE hash=? LIMIT 1', hash).toArray().length) {
      return
    }
    const previous = this.location(hash)
    if (!this.home && data.length <= inline && previous.kind === 'cloud' && local.add(hash, data)) {return}
    if (previous.kind !== 'cloud') {
      this.sql.exec('INSERT OR REPLACE INTO retired VALUES (?,?,?,?,?)', hash, data.length, ...keys(previous))
      this.sql.exec('DELETE FROM placements WHERE hash=?', hash)
    }
    this.sql.exec("DELETE FROM retired WHERE hash=? AND kind='cloud'", hash)
    this.sql.exec('INSERT OR REPLACE INTO unused VALUES(?,?,?)', hash, data.length, Date.now())
    await this.writeCloud(hash, data)
  }

  private async bytes(row: Pick<FileRow, 'hash' | 'size'>, offset?: number, location = this.location(row.hash)) {
    if (location.kind !== 'cloud') {
      const bytes = await this.external().transfer(location, row.hash, row.size, 'read')
      if ((await digest(bytes)) !== row.hash) {
        throw new Error('Storage digest mismatch')
      }
      return offset === undefined ? bytes : bytes.slice(offset, offset + chunkSize)
    }
    if (row.size <= inline) {
      // Home's small files are read on almost every prompt. Serve verified local bytes
      // (also the legacy source during backfill) without a bucket GET per skill.
      if (!this.home) {
        return this.localBytes(row.hash)
      }
      const data = await this.localBytes(row.hash).catch(() => undefined)
      if (data && (await digest(data)) === row.hash) {
        return data
      }
    }
    const object = await this.env.OBJECTS.get(
      this.prefix + row.hash,
      offset === undefined ? {} : { range: { offset, length: chunkSize } },
    )
    if (!object) {
      throw new Error('Workspace blob unavailable')
    }
    const bytes = await object.bytes()
    if (this.home && offset === undefined && (await digest(bytes)) !== row.hash) {
      throw new Error('Storage digest mismatch')
    }
    return bytes
  }

  private async localBytes(hash: string) {
    const blob = this.sql.exec<{ data: ArrayBuffer }>('SELECT data FROM local_blobs WHERE hash=?', hash).toArray()[0]
    if (blob) {return new Uint8Array(blob.data)}
    // The legacy provider resolves one component at a time in a transaction.
    // Its cold recursive path lookup otherwise scans the whole hash directory.
    const fs = this.legacy.provider()
    const bytes = fs.db.transactionSync(() => fs.readFileSync(`/${hash}`))
    if (typeof bytes === 'string') {throw new Error('Expected file bytes')}
    return new Uint8Array(bytes)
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
      return
    }
    if (this.home || size > inline) {
      await this.env.OBJECTS.delete(this.prefix + hash)
    }
    if (size <= inline) {
      this.sql.exec('DELETE FROM local_blobs WHERE hash=?', hash)
      await this.legacy.fs.rm(`/${hash}`, { force: true })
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
    this.acquire(job)
    try {
      const data = await this.bytes(file, undefined, original)
      if ((await digest(data)) !== file.hash) {
        throw new Error('Invalid source data')
      }
      this.assertWriter(job)
      this.sql.exec('INSERT OR REPLACE INTO retired VALUES (?,?,?,?,?)', file.hash, file.size, ...keys(target))
      if (target.kind === 'cloud') {
        await this.writeCloud(file.hash, data)
      } else {
        await this.external().transfer(target, file.hash, file.size, 'write', data)
      }
      const copy =
        target.kind !== 'cloud'
          ? await this.external().transfer(target, file.hash, file.size, 'read')
          : this.home || file.size > inline
            ? await (await this.env.OBJECTS.get(this.prefix + file.hash))?.bytes()
            : await this.localBytes(file.hash)
      if (!copy || (await digest(copy)) !== file.hash) {
        throw new Error('Copy verification failed')
      }
      this.assertWriter(job)
      this.ctx.storage.transactionSync(() => {
        const { n } = this.sql.exec<{ n: number }>('SELECT count(*) n FROM manifest WHERE hash=?', file.hash).one()
        const delta = new UsageDelta()
        delta.add(original, file.size, -n)
        delta.add(target, file.size, n)
        delta.apply(this.sql)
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
    const rows = this.sql.exec<FileRow>(`SELECT path,hash,size,executable FROM manifest WHERE path GLOB '.pi/agent/skills/*'
      OR path GLOB '.pi/agent/prompts/*' OR path GLOB '.agents/skills/*' OR path IN ('.pi/agent/AGENTS.md','.pi/agent/SYSTEM.md','.pi/agent/APPEND_SYSTEM.md') LIMIT 257`).toArray()
    for (const row of rows) {
      budget -= row.size + row.path.length
      if (budget < 0 || files.length >= 256) {throw new Error('Pi Home exceeds command mount limits')}
      files.push({ path: row.path, data: (await this.bytes(row)).toBase64(), executable: !!row.executable })
    }
    if (this.head().version !== version) {throw new Error('Home changed')}
    return files
  }
  manifest() {
    const placements = new Map<string, Destination>()
    for (const row of this.sql.exec<Placement & { hash: string }>('SELECT * FROM placements')) {
      placements.set(row.hash, place(row))
    }
    return {
      version: this.head().version,
      files: this.full().map(file => ({ ...file, location: placements.get(file.hash) ?? { kind: 'cloud' as const } })),
    }
  }
  async read(path: string) {
    const row = this.entry(path)
    if (!row) {
      throw new Error('File not found')
    }
    return this.bytes(row)
  }

  async preview(path: string) {
    const row = isPreviewPath(path) && this.entry(path)
    return row ? this.bytes(row) : null
  }

  check(paths: Array<string>) {
    const visible = paths.filter(isPreviewPath)
    const found = new Set(
      Array.from(
        this.sql.exec<{ path: string }>(
          'SELECT path FROM manifest WHERE path IN (SELECT value FROM json_each(?))',
          JSON.stringify(visible),
        ),
        (row) => row.path,
      ),
    )
    return visible.filter((path) => found.has(path))
  }

  list(dir: string): Array<DirectoryEntry> {
    const prefix = dir && dir !== '.' ? dir.replace(/\/$/, '') + '/' : ''
    const upper = prefix ? prefix.slice(0, -1) + '0' : null
    // Seek once per immediate child. '/' sorts just before '0'; char(1) is
    // below every valid path continuation, so files don't hide e.g. a.txt.bak.
    const rows = this.sql.exec<{ path: string }>(
      `WITH RECURSIVE children(path) AS (
        SELECT (SELECT path FROM manifest WHERE path>=?1 ORDER BY path LIMIT 1)
        UNION ALL
        SELECT (SELECT path FROM manifest WHERE path >=
          CASE instr(substr(c.path,length(?1)+1),'/')
            WHEN 0 THEN c.path||char(1)
            ELSE substr(c.path,1,length(?1)+instr(substr(c.path,length(?1)+1),'/')-1)||'0'
          END ORDER BY path LIMIT 1)
        FROM children c WHERE c.path IS NOT NULL AND (?2 IS NULL OR c.path<?2)
      ) SELECT path FROM children WHERE path IS NOT NULL AND (?2 IS NULL OR path<?2)`,
      prefix,
      upper,
    )
    return Array.from(rows, ({ path }) => {
      const child = path.slice(prefix.length)
      const end = child.indexOf('/')
      return end === -1 ? { name: child, kind: 'file' } : { name: child.slice(0, end), kind: 'folder' }
    })
  }

  files(query = '', previews = false) {
    const search = query.toLowerCase()
    const matches = []
    for (const { path } of this.cache.entries(() => this.rows())) {
      if (path.toLowerCase().includes(search) && (!previews || isPreviewPath(path))) {
        matches.push(path)
        if (previews && matches.length === 200) {
          break
        }
      }
    }
    return matches
  }

  private *searchable(prefix: string) {
    if (prefix) {
      const file = this.sql.exec<Located>(`${located} WHERE m.path=?`, prefix).toArray()[0]
      if (file) {
        if (file.size <= inline) {
          yield file
        }
        return
      }
    }
    let start = prefix ? prefix + '/' : ''
    while (true) {
      const batch: Array<Located> = prefix
        ? this.sql
            .exec<Located>(
              `${located} WHERE m.path>? AND m.path<? AND m.size<=? ORDER BY m.path LIMIT 64`,
              start,
              prefix + '0',
              inline,
            )
            .toArray()
        : this.sql.exec<Located>(`${located} WHERE m.path>? AND m.size<=? ORDER BY m.path LIMIT 64`, start, inline).toArray()
      yield* batch
      if (batch.length < 64) {
        return
      }
      start = batch[63].path
    }
  }

  async grep(pattern: string, path = '') {
    if (!pattern) {
      throw new Error('Provide a literal search string')
    }
    const hits: Array<string> = []
    const prefix = path === '.' ? '' : path.replace(/\/$/, '')
    for (const row of this.searchable(prefix)) {
      const data = await this.bytes(row, undefined, place(row))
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
    return {
      ...usage(this.sql),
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

  private acquire(jobId: string) {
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
    return version
  }

  checkout(jobId: string) {
    return { version: this.acquire(jobId), files: this.full() }
  }

  checkoutDelta(jobId: string, since?: string): Checkout {
    return checkout(this.sql, this.acquire(jobId), since, () => this.full())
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

  async readBatch(jobId: string, paths: Array<string>) {
    this.assertWriter(jobId)
    if (!Array.isArray(paths) || !paths.length || paths.length > batchFiles) {throw new Error('Invalid workspace batch')}
    const files = []
    let remaining = batchBytes
    for (const path of paths) {
      const row = typeof path === 'string' && this.entry(path)
      if (!row || row.size > remaining) {throw new Error('Missing or oversized batch file')}
      remaining -= row.size
      // A batch must not fan out into 128 S3 requests or volume round trips.
      const location = this.location(row.hash)
      files.push(location.kind === 'cloud' ? await this.bytes(row, undefined, location) : null)
    }
    this.assertWriter(jobId)
    return files
  }

  stageBatch(jobId: string, seq: number, files: unknown) {
    this.assertWriter(jobId)
    if (!Number.isSafeInteger(seq) || seq <= 0) {throw new Error('Invalid batch sequence')}
    validateBatch(files)
    const packed = JSON.stringify(files)
    if (new TextEncoder().encode(packed).length > chunkSize) {throw new Error('Workspace batch too large')}
    let remaining = batchBytes
    for (const { data } of files) {
      remaining -= Uint8Array.fromBase64(data).length
      if (remaining < 0) {throw new Error('Workspace batch too large')}
    }
    // An empty path cannot name a file. Reuse the lease's staging cleanup and
    // replace by frame sequence if the Relay lost an acknowledgement.
    this.sql.exec("INSERT OR REPLACE INTO staging VALUES('',?,?)", seq, packed)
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

  private publish(job: string, base: number, changed: Array<Entry>, removed: Array<string>, source: string, local?: LocalWrites) {
    const changes: Array<Change> = []
    const version = this.ctx.storage.transactionSync(() => {
      this.assertWriter(job, base)
      const next = base + 1
      const delta = new UsageDelta()
      const additions = new Map(changed.map((file) => [file.path, file]))
      if (additions.size !== changed.length) {
        throw new Error('Duplicate path')
      }
      for (const path of new Set([...removed, ...additions.keys()])) {
        if (!validPath(path)) {
          throw new Error('Unsafe project path')
        }
        const old = this.entry(path)
        const before = old && record(old)
        const file = additions.get(path)
        const after = file && { path, hash: file.hash, size: file.size, ...(file.executable && { executable: true }) }
        if (same(before, after)) {
          continue
        }
        changes.push({ path, before, after })
        if (before && before.hash !== after?.hash) {
          delta.add(this.location(before.hash), before.size, -1)
          this.sql.exec('INSERT OR IGNORE INTO unused VALUES(?,?,?)', before.hash, before.size, Date.now())
        }
        if (before && !after) {
          this.sql.exec('DELETE FROM manifest WHERE path=?', path)
        }
      }
      // Check additions against the post-removal tree and preceding inserts.
      // A late conflict rolls back both the manifest and the tier counters.
      for (const { path, before, after } of changes) {
        if (!after) {
          continue
        }
        if (!before) {
          validateAddition(this.sql, path)
        }
        if (before?.hash !== after.hash) {
          delta.add(this.location(after.hash), after.size, 1)
          this.sql.exec('DELETE FROM unused WHERE hash=?', after.hash)
        }
        this.sql.exec(
          `INSERT INTO manifest VALUES(?,?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET hash=excluded.hash,
            size=excluded.size, executable=excluded.executable,revision=excluded.revision,source=excluded.source`,
          path,
          after.hash,
          after.size,
          Number(!!after.executable),
          next,
          source,
        )
      }
      local?.publish(this.sql)
      delta.apply(this.sql)
      advance(this.sql, base, changes)
      this.sql.exec('INSERT INTO revisions VALUES(?,?,?,?,?)', next, job, changed.length, removed.length, Date.now())
      this.sql.exec('UPDATE head SET version=?,writer=NULL,expires=0', next)
      if (this.home) {
        this.sql.exec('UPDATE home_r2 SET version=? WHERE id=1', next)
      }
      this.sql.exec('DELETE FROM staging')
      return next
    })
    this.cache.publish(changes)
    return version
  }

  async commit(jobId: string, version: number, changes: Array<Entry>, removed: Array<string>) {
    const done = this.sql.exec<{ version: number }>('SELECT version FROM revisions WHERE job=?', jobId).toArray()[0]
    if (done) {
      return done.version
    }
    this.assertWriter(jobId, version)
    const local = new LocalWrites()
    const remaining = new Map(changes.map(file => [file.path, file]))
    if (remaining.size !== changes.length) {throw new Error('Duplicate path')}
    let seq = 0
    while (true) {
      const batch = this.sql.exec<{ start: number; data: string }>(
        "SELECT start,data FROM staging WHERE path='' AND start>? ORDER BY start LIMIT 1", seq,
      ).toArray()[0]
      if (!batch) {break}
      seq = batch.start
      const files: unknown = JSON.parse(batch.data)
      validateBatch(files)
      for (const { path, data } of files) {
        this.assertWriter(jobId, version)
        const file = remaining.get(path)
        const bytes = Uint8Array.fromBase64(data)
        if (!file || file.size !== bytes.length) {throw new Error('Unexpected or incomplete batch file')}
        remaining.delete(path)
        await this.store(file.hash, bytes, local)
      }
    }
    for (const file of remaining.values()) {
      this.assertWriter(jobId, version)
      await this.store(file.hash, this.staged(file), local)
    }
    return this.publish(jobId, version, changes, removed, jobId.split('/')[0], local)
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
    const version = this.acquire(id)
    try {
      const hash = await digest(data)
      const local = new LocalWrites()
      await this.store(hash, data, local)
      this.publish(
        id,
        version,
        [{ path, hash, size: data.length, executable: executable ?? !!current?.executable }],
        [],
        sessionId,
        local,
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
    const version = this.acquire(job)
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
      this.cache = new ManifestCache()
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

  // Bound work on upgrade and resume by content hash, so renames and duplicate paths cannot
  // skip a blob. New writes already go to R2. Never recall an explicitly offloaded file.
  private async backfillHome() {
    const { cursor } = this.sql.exec<{ cursor: string | null }>('SELECT cursor FROM home_r2 WHERE id=1').one()
    if (cursor === null) {
      return
    }
    const rows = this.sql
      .exec<Pick<FileRow, 'hash' | 'size'>>('SELECT hash,size FROM manifest WHERE hash>? ORDER BY hash LIMIT ?', cursor, homeBatch)
      .toArray()
    let after = cursor
    let retry = false
    for (const { hash, size } of rows) {
      if (hash === after) {
        continue
      }
      if (this.head().writer) {
        retry = true
        break
      }
      if (size <= inline && this.location(hash).kind === 'cloud') {
        // Serialize one copy with relocation and cleanup. Retry from the failed hash
        // without discarding the local source or resetting the Durable Object.
        const copied = await this.ctx.blockConcurrencyWhile(async () => {
          try {
            const bytes = await this.bytes({ hash, size }, undefined, { kind: 'cloud' })
            await this.putObject(hash, bytes)
            return true
          } catch {
            return false
          }
        })
        if (!copied) {
          retry = true
          break
        }
      }
      after = hash
    }
    const pending = retry || rows.length === homeBatch
    this.sql.exec('UPDATE home_r2 SET cursor=? WHERE id=1', pending ? after : null)
    if (pending) {
      return retry ? leaseTime : 1000
    }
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
        if (!this.home && place.kind === 'cloud' && size <= inline) {
          // Local deletion needs no second queue: keep the unused marker until
          // both the compact blob and any pre-upgrade copy are gone.
          await this.ctx.blockConcurrencyWhile(async () => {
            await this.discard(hash, size, place)
            this.sql.exec('DELETE FROM placements WHERE hash=?', hash)
            this.sql.exec('DELETE FROM unused WHERE hash=?', hash)
          })
          continue
        }
        this.sql.exec('INSERT OR REPLACE INTO retired VALUES (?,?,?,?,?)', hash, size, ...keys(place))
        this.sql.exec('DELETE FROM placements WHERE hash=?', hash)
      }
      this.sql.exec('DELETE FROM unused WHERE hash=?', hash)
    }
    await this.cleanRetired()
    const retry = this.home && (await this.backfillHome())
    if (retry) {
      await this.ctx.storage.setAlarm(Date.now() + retry)
    } else if (this.sql.exec('SELECT 1 FROM unused LIMIT 1').toArray().length) {
      this.schedule()
    } else if (this.sql.exec('SELECT 1 FROM retired LIMIT 1').toArray().length) {
      await this.ctx.storage.setAlarm(Date.now() + 3_600_000)
    }
  }
}
