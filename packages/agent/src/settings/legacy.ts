import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from '@bangent/internal/database'
import { type AgentDir, writeJsonFile } from '../pi/agent-dir'

/** Settings as 0006 and 0007 saved them: `{ version: 1, provider, model?, credentials: { <provider>: { auth, value } } }`. */
type Saved = { provider: string; model?: string; credentials: Record<string, string> }

function parseSaved(raw: string): Saved | undefined {
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (body === null || typeof body !== 'object') return undefined
  const { version, provider, model, credentials } = body as Record<string, unknown>
  if (version !== 1 || typeof provider !== 'string' || (model !== undefined && typeof model !== 'string')) return undefined
  if (credentials === null || typeof credentials !== 'object' || Array.isArray(credentials)) return undefined
  const keys: Record<string, string> = {}
  for (const [id, entry] of Object.entries(credentials as Record<string, unknown>)) {
    const value = (entry as { value?: unknown } | null)?.value
    if (typeof value !== 'string' || value === '') return undefined
    keys[id] = value
  }
  return { provider, ...(model !== undefined && { model }), credentials: keys }
}

/**
 * Moves settings saved before ADR 0008 into Pi's files, once: the owner's `user_settings` row, else `<data dir>/settings.json`,
 * becomes `models.json` (each credential as its provider's `apiKey`) and `settings.json` (`defaultProvider`, `defaultModel`).
 * Only while `models.json` does not exist; the row or file is deleted after. Returns a line for the log, never a key.
 */
export function moveSavedSettings({ databasePath, dataDir, agent }: { databasePath: string; dataDir: string; agent: AgentDir }): string | undefined {
  const legacyPath = join(dataDir, 'settings.json')
  const db = openDatabase(databasePath)
  try {
    const row = db
      .query<{ user_id: string; body: string }, []>('SELECT user_id, body FROM user_settings WHERE user_id = (SELECT user_id FROM users ORDER BY created_at, rowid LIMIT 1)')
      .get()
    const source = row ? { where: 'the account settings in the database', raw: row.body } : existsSync(legacyPath) ? { where: legacyPath, raw: readFileSync(legacyPath, 'utf8') } : undefined
    if (source === undefined) return undefined
    if (existsSync(agent.modelsPath)) return `bangent settings: ${source.where} not moved, ${agent.modelsPath} already exists`
    const saved = parseSaved(source.raw)
    if (saved === undefined) return `bangent settings: ${source.where} not moved, it is not valid; enter the key again in Settings`
    const providers = Object.fromEntries(Object.entries(saved.credentials).map(([id, apiKey]) => [id, { apiKey }]))
    writeJsonFile(agent.modelsPath, { $schema: 'https://pi.dev/schemas/models.schema.json', providers })
    if (saved.provider !== 'fake' && saved.model !== undefined && !existsSync(agent.settingsPath)) agent.setDefaultModel(saved.provider, saved.model)
    if (row) db.query('DELETE FROM user_settings WHERE user_id = ?').run(row.user_id)
    else rmSync(legacyPath, { force: true })
    return `bangent settings: moved ${source.where} to ${agent.modelsPath}${saved.provider !== 'fake' && saved.model !== undefined ? ` and ${agent.settingsPath}` : ''}`
  } finally {
    db.close()
  }
}
