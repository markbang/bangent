import { ApiError, assertNoQuery, readJson } from '@bangent/internal/http'
import { paths } from '@bangent/protocol'
import type { CommandVariable, SettingsView } from '@bangent/protocol'
import type { Hono } from 'hono'
import { validCommandVariable } from '../../relay/src/wire'
import type { AuthEnv } from '../src/auth/http'
import { SecretBox } from './secret-box'
import type { Sealed } from './secret-box'

const changed = () => new ApiError(409, 'invalid-settings', 'Command variables changed. Reload and try again.')
const describe = ({ name, revision }: CommandVariable) => JSON.stringify([name, revision])

export class CommandEnvironment {
  private readonly box: SecretBox

  constructor(
    private sql: SqlStorage,
    bucket: R2Bucket,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS command_environment (
      name TEXT PRIMARY KEY, revision TEXT NOT NULL, nonce BLOB NOT NULL, ciphertext BLOB NOT NULL)`)
    this.box = new SecretBox(bucket, 'private/command-key-v1', () => !this.list().length)
  }

  list() {
    return this.sql.exec<CommandVariable>('SELECT name,revision FROM command_environment ORDER BY name').toArray()
  }

  async snapshot(): Promise<Record<string, string>> {
    const rows = this.sql.exec<CommandVariable & Sealed>('SELECT * FROM command_environment ORDER BY name').toArray()
    const entries = await Promise.all(rows.map(async (row) => [row.name, await this.box.open(describe(row), row)] as const))
    const current = this.list()
    if (rows.length !== current.length || rows.some((row, i) => row.revision !== current[i].revision)) {
      throw changed()
    }
    return Object.fromEntries(entries)
  }

  routes(app: Hono<AuthEnv>, view: () => SettingsView) {
    app.put(paths.settingsEnvironment, async (c) => {
      assertNoQuery(c)
      const { name, value, revision } = await readJson(c, 'Command variable', 'invalid-settings', 32 * 1024)
      if (typeof name !== 'string' || typeof value !== 'string' || !validCommandVariable(name, value)) {
        throw new ApiError(400, 'invalid-settings', 'Use a non-reserved shell variable and a single-line value of 1–4096 bytes.')
      }
      const next = { name, revision: crypto.randomUUID() }
      const { nonce, ciphertext } = await this.box.seal(describe(next), value)
      const current = this.list()
      if (current.find((row) => row.name === name)?.revision !== revision) {
        throw changed()
      }
      if (revision === undefined && current.length >= 32) {
        throw new ApiError(400, 'invalid-settings', 'Remove a variable before adding another. Maximum: 32.')
      }
      this.sql.exec('INSERT OR REPLACE INTO command_environment VALUES (?,?,?,?)', name, next.revision, nonce, ciphertext)
      return c.json(view())
    })
    app.delete(paths.settingsEnvironment, async (c) => {
      assertNoQuery(c)
      const { name, revision } = await readJson(c, 'Command variable', 'invalid-settings', 1024)
      if (
        typeof name !== 'string' ||
        typeof revision !== 'string' ||
        !this.sql.exec('DELETE FROM command_environment WHERE name=? AND revision=?', name, revision).rowsWritten
      ) {
        throw changed()
      }
      return c.json(view())
    })
  }
}
