import { Database } from 'bun:sqlite'
import { mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { loginGenerationHeader, paths } from '../packages/protocol/src'

type FileEntry = { path: string; hash: string; size: number; executable?: boolean }
type Attachment = { id: string; filename: string; mediaType: string; size: number }
type Session = { id: string; updated: number; attachments: Array<Attachment> }
type SessionRef = { id: string; hash: string; attachments: Array<Attachment & { hash: string }> }
type Metadata = { name: string; brief: string; defaults: Array<string>; files: Array<FileEntry> }
type Project = Metadata & { version: number; sessions: Array<{ id: string; updated: number }> }
type Archive = Metadata & { format: 'bangent/1'; sessions: Array<SessionRef> }
type OldChat = {
  id: string
  title: string
  manual: number
  archived: number
  prompted: number
  created: number
  updated: number
  file: string | null
  draft: string
  running: number | null
}
type Send = (path: string, method?: string, body?: unknown) => Promise<Response>
const sha = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data))
function segment(id: string) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
    throw new Error('Invalid id in archive')
  }
  return id
}
async function login() {
  const { BANGENT_URL: url, BANGENT_OWNER_EMAIL: email, BANGENT_OWNER_PASSWORD: password } = process.env
  if (!url || !email || !password) {
    throw new Error('Set BANGENT_URL, BANGENT_OWNER_EMAIL and BANGENT_OWNER_PASSWORD in your environment.')
  }
  const { origin, protocol, hostname } = new URL(url)
  if (protocol !== 'https:' && !(protocol === 'http:' && ['localhost', '127.0.0.1'].includes(hostname))) {
    throw new Error('Use an HTTPS Worker URL.')
  }
  const headers = new Headers({ origin })
  const send: Send = async (path, method = 'GET', body) => {
    const request = new Headers(headers)
    const bytes = ArrayBuffer.isView(body) ? body : undefined
    if (!bytes) {
      request.set('content-type', 'application/json')
    }
    const init: RequestInit = { method, headers: request, redirect: 'error' }
    if (body !== undefined) {
      init.body = bytes ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice() : JSON.stringify(body)
    }
    const res = await fetch(origin + path, init)
    if (!res.ok) {
      throw new Error(
        `${method} ${path.split('?')[0]}: HTTP ${res.status}. Check credentials, active jobs, storage and name/id conflicts.`,
      )
    }
    return res
  }
  const response = await send(paths.login, 'POST', { email, password })
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  const csrf = cookie.match(/bangent_csrf=([^;]+)/)?.[1]
  const generation = response.headers.get(loginGenerationHeader)
  if (!csrf || !generation) {
    throw new Error('Missing Worker login headers.')
  }
  headers.set('cookie', cookie)
  headers.set('x-csrf-token', csrf)
  headers.set(loginGenerationHeader, generation)
  return send
}

class ArchiveStore {
  constructor(private directory: string) {}
  private path(hash: string) {
    if (!/^[0-9a-f]{64}$/.test(hash)) {
      throw new Error('Invalid archive hash')
    }
    return join(this.directory, hash)
  }
  async read(hash: string) {
    const data = await Bun.file(this.path(hash)).bytes()
    if (sha(data) !== hash) {
      throw new Error(`Corrupt archive file: ${hash}`)
    }
    return data
  }
  async put(data: Uint8Array, expected?: string) {
    const hash = sha(data)
    if (expected && hash !== expected) {
      throw new Error('Workspace changed. Stop edits and create a fresh backup.')
    }
    if (data.length > 16 * 1024 * 1024) {
      throw new Error('Archive record exceeds 16 MiB. Split the file or transcript before migrating.')
    }
    await Bun.write(this.path(hash), data, { mode: 0o600 })
    return hash
  }
  async session(chat: Session, read: (file: Attachment) => Promise<Uint8Array>): Promise<SessionRef> {
    const attachments = []
    for (const file of chat.attachments) {
      const bytes = await read(file)
      if (file.size !== bytes.length) {
        throw new Error('Incomplete attachment')
      }
      attachments.push({ ...file, hash: await this.put(bytes) })
    }
    return { id: chat.id, attachments, hash: await this.put(encode(chat)) }
  }
  private manifest() {
    return join(this.directory, 'manifest.json')
  }
  async finish(project: Metadata, sessions: Array<SessionRef>) {
    const { name, brief, defaults, files } = project
    const archive: Archive = { format: 'bangent/1', name, brief, defaults, files, sessions }
    await Bun.write(this.manifest(), JSON.stringify(archive, null, 2), { mode: 0o600 })
    return archive
  }
  async verify() {
    // The archive is owner-produced; all ids and content addresses are checked before use.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const archive = (await Bun.file(this.manifest()).json()) as Archive
    if (archive.format !== 'bangent/1') {
      throw new Error('Expected a bangent/1 project archive.')
    }
    for (const item of archive.files) {
      if ((await this.read(item.hash)).length !== item.size) {
        throw new Error('File size mismatch')
      }
    }
    for (const item of archive.sessions) {
      segment(item.id)
      const data: unknown = JSON.parse(new TextDecoder().decode(await this.read(item.hash)))
      if (!data || typeof data !== 'object' || !('id' in data) || data.id !== item.id) {
        throw new Error('Session metadata mismatch')
      }
      if (!('attachments' in data) || !Array.isArray(data.attachments) || data.attachments.length !== item.attachments.length) {
        throw new Error('Attachment list mismatch')
      }
      for (const [i, file] of item.attachments.entries()) {
        segment(file.id)
        const { hash, ...metadata } = file
        if (JSON.stringify(data.attachments[i]) !== JSON.stringify(metadata) || (await this.read(hash)).length !== file.size) {
          throw new Error('Attachment metadata mismatch')
        }
      }
    }
    return archive
  }
}

async function decode<T>(response: Response) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The owner API returns this version of the export protocol.
  return (await response.json()) as T
}

async function backup(send: Send, store: ArchiveStore, id: string) {
  const root = paths.project(id)
  const load = async () => decode<Project>(await send(`${root}/export`))
  const project = await load()
  for (const file of project.files) {
    await store.put(await (await send(`${root}/file?path=${encodeURIComponent(file.path)}`)).bytes(), file.hash)
  }
  const sessions = []
  for (const { id } of project.sessions) {
    const chat = await decode<Session>(await send(`${paths.session(id)}/export`))
    sessions.push(await store.session(chat, async (file) => (await send(paths.attachment(id, file.id))).bytes()))
  }
  if (JSON.stringify(project) !== JSON.stringify(await load())) {
    throw new Error('Project changed. Stop edits and create a fresh backup.')
  }
  return store.finish(project, sessions)
}

async function restore(send: Send, store: ArchiveStore, name?: string) {
  const archive = await store.verify()
  const { defaults, brief, sessions, files } = archive
  const result = await send('/api/projects/import', 'POST', {
    name: name || archive.name,
    defaults,
    brief,
    ids: sessions.map((s) => s.id),
  })
  const { project } = await decode<{ project: { id: string } }>(result)
  const root = paths.project(project.id)
  process.stdout.write(`Created ${project.id}. If interrupted, remove this incomplete project before retrying.\n`)
  for (const file of files) {
    const query = new URLSearchParams({ path: file.path, hash: '', executable: file.executable ? '1' : '0' })
    await send(`${root}/file?${query}`, 'PUT', await store.read(file.hash))
  }
  for (const chat of sessions) {
    await send(`${root}/import`, 'POST', await store.read(chat.hash))
    for (const { id, filename, mediaType, hash } of chat.attachments) {
      await send(
        `${paths.session(chat.id)}/import/${id}?${new URLSearchParams({ filename, mediaType })}`,
        'PUT',
        await store.read(hash),
      )
    }
  }
  const check = await decode<Project>(await send(`${root}/export`))
  const hashes = new Map(check.files.map((file) => [file.path, file.hash]))
  if (
    check.sessions.length !== sessions.length ||
    hashes.size !== files.length ||
    files.some((file) => hashes.get(file.path) !== file.hash)
  ) {
    throw new Error('Restore verification failed')
  }
  return archive
}

async function legacy(store: ArchiveStore, cwd: string) {
  const data = resolve(process.env.BANGENT_DATA ?? '/data')
  const oldRoot = process.env.BANGENT_OLD_ROOT ?? '/workspace'
  const root = realpathSync(process.env.BANGENT_WORKSPACE_ROOT ?? oldRoot)
  function mapped(file: string) {
    if (!file.startsWith(`${oldRoot}/`)) {
      throw new Error('Pi file is outside BANGENT_OLD_ROOT')
    }
    const local = realpathSync(join(root, file.slice(oldRoot.length)))
    if (!local.startsWith(root + sep)) {
      throw new Error('File is outside the workspace')
    }
    return local
  }
  const name = cwd.slice(oldRoot.length + 1)
  if (!name || name.includes('/') || name.startsWith('.')) {
    throw new Error('Pass one original absolute Compose project path, e.g. /workspace/my-project')
  }
  const folder = mapped(cwd)
  const db = new Database(join(data, 'bangent.sqlite'), { readonly: true })
  try {
    const files: Array<FileEntry> = []
    const skip = new Set(['.git', '.pi', 'node_modules', '.cache', '.wrangler', '.data', '.venv', '__pycache__'])
    async function walk(dir = '') {
      for (const entry of readdirSync(join(folder, dir), { withFileTypes: true })) {
        if (
          skip.has(entry.name) ||
          entry.name.startsWith('.env') ||
          entry.name.startsWith('.dev.vars') ||
          entry.isSymbolicLink()
        ) {
          continue
        }
        const path = dir ? `${dir}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          await walk(path)
        } else if (entry.isFile()) {
          const source = join(folder, path)
          const stat = statSync(source)
          if (stat.size > 16 * 1024 * 1024) {
            throw new Error(`File over 16 MiB: ${path}`)
          }
          const hash = await store.put(await Bun.file(source).bytes())
          files.push({ path, hash, size: stat.size, executable: !!(stat.mode & 0o111) })
        }
      }
    }
    await walk()
    const sessions = []
    const rows = db
      .query<OldChat, [string]>(
        `SELECT session_id id,title,title_manual manual,archived,prompted,created_at created,updated_at updated,
      pi_session_file file,draft,run_started_at running FROM sessions WHERE cwd=? AND deleted_at IS NULL`,
      )
      .all(cwd)
    for (const { file, draft, running, ...chat } of rows) {
      if (running) {
        throw new Error('Stop active sessions before migrating.')
      }
      const jsonl = file ? await Bun.file(mapped(file)).text() : ''
      const attachments = db
        .query<
          Attachment,
          [string]
        >('SELECT attachment_id id,filename,media_type mediaType,size FROM attachments WHERE session_id=?')
        .all(chat.id)
      const usage = db
        .query(
          'SELECT usage_id id,at,provider,model,input,output,cache_read cacheRead,cache_write cacheWrite,cost FROM usage WHERE session_id=?',
        )
        .all(chat.id)
      const record = { ...chat, usage, attachments, runtime: { jsonl, draft } }
      sessions.push(
        await store.session(record, (item) => Bun.file(join(data, 'attachments', segment(chat.id), segment(item.id))).bytes()),
      )
    }
    const brief = db.query<{ body: string }, [string]>('SELECT body FROM project_briefs WHERE cwd=?').get(cwd)?.body ?? ''
    const defaults = db
      .query<{ body: string }, [string]>('SELECT body FROM project_defaults WHERE cwd=? ORDER BY rowid')
      .all(cwd)
      .map((row) => row.body)
    return await store.finish({ name, files, brief, defaults }, sessions)
  } finally {
    db.close()
  }
}

async function main() {
  const [, , mode, folder, project] = Bun.argv
  if (mode === 'list') {
    const send = await login()
    try {
      const info = await decode<{ projects: Array<{ id: string; name: string }> }>(await send(paths.projects))
      for (const { id, name } of info.projects) {
        process.stdout.write(`${id}\t${name}\n`)
      }
      return
    } finally {
      await send(paths.logout, 'POST').catch(() => {})
    }
  }
  if (
    !folder ||
    !['backup', 'restore', 'verify', 'legacy'].includes(mode) ||
    (!project && (mode === 'backup' || mode === 'legacy'))
  ) {
    throw new Error(
      'bun run cloud:archive list | <backup|restore|verify|legacy> FOLDER [PROJECT_ID | NEW_NAME | /workspace/OLD_NAME]',
    )
  }
  if (mode === 'backup' || mode === 'legacy') {
    mkdirSync(folder, { mode: 0o700 })
  }
  const store = new ArchiveStore(folder)
  if (mode === 'legacy') {
    return legacy(store, project)
  }
  if (mode === 'verify') {
    return store.verify()
  }
  const send = await login()
  try {
    return mode === 'backup' ? await backup(send, store, project) : await restore(send, store, project)
  } finally {
    await send(paths.logout, 'POST').catch(() => {})
  }
}
if (import.meta.main) {
  const archive = await main()
  if (archive) {
    process.stdout.write(`OK: ${archive.files.length} files, ${archive.sessions.length} chats.\n`)
  }
}
