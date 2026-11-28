import type { Database } from 'bun:sqlite'
import { existsSync, rmSync } from 'node:fs'
import { openDatabase } from '../db/database'
import { parseSettings, serializeSettings, type Settings, type SettingsSource, SettingsStore } from './store'

const ownerQuery = 'SELECT user_id FROM users ORDER BY created_at, rowid LIMIT 1'

/**
 * Settings of the owner account, one `user_settings` row per user in SQLite. Before an account exists the legacy
 * `settings.json` still configures the server; setup moves it, credentials included, into the owner's row and deletes it.
 */
export class OwnerSettingsStore implements SettingsSource {
  readonly #db: Database
  readonly #legacyPath: string
  #legacy: SettingsStore | undefined
  #closed = false

  constructor({ path, legacyPath }: { path: string; legacyPath: string }) {
    this.#db = openDatabase(path)
    this.#legacyPath = legacyPath
    this.#legacy = existsSync(legacyPath) ? new SettingsStore({ path: legacyPath }) : undefined
    const owner = this.#owner()
    if (owner !== undefined && this.#legacy !== undefined) this.#db.transaction(() => claimLegacySettings(this.#db, owner, this.#legacy))()
    if (owner !== undefined) this.#dropLegacy()
  }

  get(): Settings | undefined {
    const owner = this.#owner()
    if (owner === undefined) return this.#legacy?.get()
    const row = this.#db.query<{ body: string }, [string]>('SELECT body FROM user_settings WHERE user_id = ?').get(owner)
    return row ? parseSettings(`of account ${owner}`, row.body, 'save them again in Settings') : undefined
  }

  save(settings: Settings): void {
    const owner = this.#owner()
    if (owner === undefined) throw new Error('No account exists yet; finish setup before saving settings.')
    this.#db
      .query('INSERT INTO user_settings (user_id, body, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET body = ?2, updated_at = ?3')
      .run(owner, serializeSettings(settings), Date.now())
  }

  delete(): void {
    const owner = this.#owner()
    if (owner === undefined) {
      this.#legacy?.delete()
      return
    }
    this.#db.query('DELETE FROM user_settings WHERE user_id = ?').run(owner)
  }

  /** For the setup transaction: copies the legacy file to the new owner's row; the returned step deletes the file after commit. */
  claim(db: Database, userId: string): () => void {
    claimLegacySettings(db, userId, this.#legacy)
    return () => this.#dropLegacy()
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#db.close()
  }

  #owner(): string | undefined {
    return this.#db.query<{ user_id: string }, []>(ownerQuery).get()?.user_id
  }

  #dropLegacy(): void {
    rmSync(this.#legacyPath, { force: true })
    this.#legacy = undefined
  }
}

function claimLegacySettings(db: Database, userId: string, legacy: SettingsStore | undefined): void {
  const settings = legacy?.get()
  if (settings === undefined) return
  db.query('INSERT INTO user_settings (user_id, body, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO NOTHING').run(userId, serializeSettings(settings), Date.now())
}
