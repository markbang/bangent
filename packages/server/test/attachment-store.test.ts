import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { AttachmentStore, AttachmentTooLargeError, MAX_ATTACHMENT_BYTES, uploadTimeoutMs } from '../../agent/src/attachments/attachment-store'
import { SessionStore } from '../../agent/src/sessions/session-store'

const tempDirs: Array<string> = []
const stores: Array<AttachmentStore | SessionStore> = []

afterEach(() => {
  for (const store of stores.splice(0)) {store.close()}
  for (const dir of tempDirs.splice(0)) {rmSync(dir, { recursive: true, force: true })}
})

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-attachments-'))
  tempDirs.push(dir)
  const path = join(dir, 'bangent.sqlite')
  const root = join(dir, 'attachments')
  const start = () => {
    const sessionStore = new SessionStore({ path })
    const attachments = new AttachmentStore({ path, root })
    stores.push(sessionStore, attachments)
    return { sessions: Object.assign(sessionStore.forOwner('user-a'), { close: () => sessionStore.close() }), attachments }
  }
  return { root, path, start, ...start() }
}

const bytes = (text: string) => new TextEncoder().encode(text)

const filesUnder = (dir: string): Array<string> =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name) : []

describe('AttachmentStore', () => {
  test('saves bytes under the session and reads them back with metadata', () => {
    const { sessions, attachments, root } = setup()
    const { id } = sessions.create({ cwd: '/tmp' })
    const saved = attachments.save({ sessionId: id, filename: 'notes.txt', mediaType: 'text/plain', data: bytes('hello') })
    expect(saved).toMatchObject({ sessionId: id, filename: 'notes.txt', mediaType: 'text/plain', size: 5 })
    const stored = attachments.get(id, saved.id)!
    expect(stored).toMatchObject({ id: saved.id, filename: 'notes.txt', mediaType: 'text/plain', size: 5 })
    expect(readFileSync(stored.path, 'utf8')).toBe('hello')
    expect(filesUnder(root)).toEqual([saved.id])
  })

  test('a file over 10 MB is refused before anything is written', () => {
    const { sessions, attachments, root } = setup()
    const { id } = sessions.create({ cwd: '/tmp' })
    const save = () =>
      attachments.save({ sessionId: id, filename: 'big.bin', mediaType: 'application/octet-stream', data: new Uint8Array(MAX_ATTACHMENT_BYTES + 1) })
    expect(save).toThrow(AttachmentTooLargeError)
    expect(filesUnder(root)).toEqual([])
    expect(attachments.save({ sessionId: id, filename: 'max.bin', mediaType: 'application/octet-stream', data: new Uint8Array(MAX_ATTACHMENT_BYTES) }).size).toBe(
      MAX_ATTACHMENT_BYTES,
    )
  })

  test('a traversal filename keeps only its basename and the bytes stay inside the session directory', () => {
    const { sessions, attachments, root } = setup()
    const { id } = sessions.create({ cwd: '/tmp' })
    const saved = attachments.save({ sessionId: id, filename: '../../evil.txt', mediaType: 'text/plain', data: bytes('x') })
    expect(saved.filename).toBe('evil.txt')
    expect(attachments.save({ sessionId: id, filename: String.raw`..\..\win.txt`, mediaType: 'text/plain', data: bytes('x') }).filename).toBe('win.txt')
    expect(attachments.save({ sessionId: id, filename: '\u0000..', mediaType: 'text/plain', data: bytes('x') }).filename).toBe('attachment')
    expect(attachments.get(id, saved.id)!.path.startsWith(join(root, id) + sep)).toBe(true)
    expect(readdirSync(join(root, '..')).sort()).toEqual(['attachments', 'bangent.sqlite', 'bangent.sqlite-shm', 'bangent.sqlite-wal'])
    expect(() => attachments.save({ sessionId: '../escape', filename: 'a', mediaType: 'text/plain', data: bytes('x') })).toThrow('must match')
  })

  test('an unknown session is refused, and another session cannot read the attachment', () => {
    const { sessions, attachments } = setup()
    const owner = sessions.create({ cwd: '/tmp' })
    const other = sessions.create({ cwd: '/tmp' })
    expect(() => attachments.save({ sessionId: 'session-missing', filename: 'a', mediaType: 'text/plain', data: bytes('x') })).toThrow(
      'No session session-missing',
    )
    const saved = attachments.save({ sessionId: owner.id, filename: 'a.txt', mediaType: 'text/plain', data: bytes('x') })
    expect(attachments.get(other.id, saved.id)).toBeUndefined()
    expect(attachments.get(owner.id, '../a.txt')).toBeUndefined()
    expect(attachments.get(owner.id, crypto.randomUUID())).toBeUndefined()
  })

  test('removeSession deletes the rows and the directory', () => {
    const { sessions, attachments, root } = setup()
    const drop = sessions.create({ cwd: '/tmp' })
    const keep = sessions.create({ cwd: '/tmp' })
    const dropped = attachments.save({ sessionId: drop.id, filename: 'a.txt', mediaType: 'text/plain', data: bytes('a') })
    const kept = attachments.save({ sessionId: keep.id, filename: 'b.txt', mediaType: 'text/plain', data: bytes('b') })
    attachments.removeSession(drop.id)
    expect(attachments.get(drop.id, dropped.id)).toBeUndefined()
    expect(existsSync(join(root, drop.id))).toBe(false)
    expect(readFileSync(attachments.get(keep.id, kept.id)!.path, 'utf8')).toBe('b')
  })

  test('a reopen of the same database and root serves the same bytes', () => {
    const { sessions, attachments, start } = setup()
    const { id } = sessions.create({ cwd: '/tmp' })
    const saved = attachments.save({ sessionId: id, filename: 'notes.txt', mediaType: 'text/plain', data: bytes('durable') })
    sessions.close()
    attachments.close()

    const after = start()
    const stored = after.attachments.get(id, saved.id)!
    expect(stored).toMatchObject({ filename: 'notes.txt', mediaType: 'text/plain', size: 7 })
    expect(readFileSync(stored.path, 'utf8')).toBe('durable')
  })

  test('a chunked upload becomes the same attachment a single write makes', () => {
    const { sessions, attachments, path, root } = setup()
    const { id } = sessions.create({ cwd: '/tmp' })
    const { upload } = attachments.beginUpload({ sessionId: id, filename: '../../notes.txt', mediaType: 'text/plain; charset=utf-8', size: 5 })
    expect(upload).toMatchObject({ filename: 'notes.txt', mediaType: 'text/plain', size: 5, offset: 0 })
    expect(attachments.appendUpload({ sessionId: id, uploadId: upload.id, chunk: bytes('ab') })).toEqual({ offset: 2 })
    expect(attachments.appendUpload({ sessionId: id, uploadId: upload.id, chunk: bytes('cde') })).toMatchObject({ offset: 5 })
    const stored = attachments.get(id, upload.id)!
    expect(readFileSync(stored.path, 'utf8')).toBe('abcde')
    expect(filesUnder(root)).toEqual([upload.id])
    const remaining = new Database(path).query<{ count: number }, []>('SELECT COUNT(*) AS count FROM attachment_uploads').get()
    expect(remaining?.count).toBe(0)
  })

  test('a part file that already holds every byte completes when the final chunk is retried', () => {
    const { sessions, attachments, path, root } = setup()
    const { id } = sessions.create({ cwd: '/tmp' })
    const { upload } = attachments.beginUpload({ sessionId: id, filename: 'cut.txt', mediaType: 'text/plain', size: 5 })
    attachments.appendUpload({ sessionId: id, uploadId: upload.id, chunk: bytes('ab'), offset: 0 })
    // Simulate a crash after the final bytes landed on disk, before #complete renamed the file.
    writeFileSync(join(root, id, '.uploads', `${upload.id}.part`), bytes('cde'), { flag: 'a' })
    expect(attachments.uploadState(id, upload.id)?.offset).toBe(5)
    const done = attachments.appendUpload({ sessionId: id, uploadId: upload.id, chunk: bytes('cde'), offset: 2 })
    expect(done.offset).toBe(5)
    expect(done.attachment?.id).toBe(upload.id)
    expect(readFileSync(attachments.get(id, upload.id)!.path, 'utf8')).toBe('abcde')
    const remaining = new Database(path).query<{ count: number }, []>('SELECT COUNT(*) AS count FROM attachment_uploads').get()
    expect(remaining?.count).toBe(0)
  })

  test('a part file of an abandoned session directory is removed with the session', () => {
    const { sessions, attachments } = setup()
    const { id } = sessions.create({ cwd: '/tmp' })
    const { upload } = attachments.beginUpload({ sessionId: id, filename: 'a.txt', mediaType: 'text/plain', size: 4 })
    attachments.appendUpload({ sessionId: id, uploadId: upload.id, chunk: bytes('ab') })
    attachments.removeSession(id)
    expect(attachments.uploadState(id, upload.id)).toBeUndefined()
  })

  test('an upload nobody finished is dropped a day later across sessions, and an unknown session cannot start one', () => {
    const { sessions, attachments, path, root } = setup()
    const { id } = sessions.create({ cwd: '/tmp' })
    const { id: other } = sessions.create({ cwd: '/tmp' })
    const { upload } = attachments.beginUpload({ sessionId: id, filename: 'a.txt', mediaType: 'text/plain', size: 4 })
    attachments.appendUpload({ sessionId: id, uploadId: upload.id, chunk: bytes('ab') })
    new Database(path).query('UPDATE attachment_uploads SET created_at = ? WHERE upload_id = ?').run(Date.now() - uploadTimeoutMs - 1, upload.id)
    expect(attachments.uploadState(id, upload.id)?.offset).toBe(2)
    attachments.beginUpload({ sessionId: other, filename: 'b.txt', mediaType: 'text/plain', size: 1 })
    expect(attachments.uploadState(id, upload.id)).toBeUndefined()
    expect(existsSync(join(root, id, '.uploads', `${upload.id}.part`))).toBe(false)
    expect(() => attachments.beginUpload({ sessionId: 'session-missing', filename: 'a', mediaType: 'text/plain', size: 1 })).toThrow(
      'No session session-missing',
    )
  })
})
