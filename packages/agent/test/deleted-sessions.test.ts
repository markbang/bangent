import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '@bangent/internal/database'
import { AttachmentStore } from '../src/attachments/attachment-store'
import { deletedSessions } from '../src/sessions/deleted-sessions'
import { SessionStore } from '../src/sessions/session-store'

test('closing the session store leaves expired deletions to the next agent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-deletion-'))
  const path = join(dir, 'sessions.sqlite')
  const db = openDatabase(path)
  db.run("INSERT INTO users VALUES ('owner', 'owner@example.com', '', 1)")
  db.close()
  const attachments = new AttachmentStore({ path, root: `${path}.files` })
  const first = new SessionStore({ path })
  const errors: Array<string> = []
  const options = { attachments, windowMs: 0, log: (line: string) => errors.push(line) }
  try {
    const owner = first.forOwner('owner')
    const { id } = owner.create({ cwd: '/private' })
    const cleanup = deletedSessions({ ...options, store: first })
    cleanup.deleted(id, owner.markDeleted(id)!)
    first.close()
    await Bun.sleep(10)
    expect(errors).toEqual([])
    const next = new SessionStore({ path })
    try {
      expect(next.deleted().map(row => row.id)).toEqual([id])
      deletedSessions({ ...options, store: next })
      await Bun.sleep(10)
      expect(next.deleted()).toEqual([])
      expect(errors).toEqual([])
    } finally {next.close()}
  } finally {
    first.close()
    attachments.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
