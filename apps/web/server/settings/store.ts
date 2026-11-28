import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { AuthFormId } from './catalogue'

export type StoredCredential = { auth: AuthFormId; value: string }

/** What the user saved on the settings page. Credentials are kept per provider, so switching back needs no new paste. */
export type Settings = {
  provider: string
  model?: string
  credentials: Readonly<Record<string, StoredCredential>>
}

const version = 1
const authForms = new Set<string>(['api-key', 'subscription-token'])

/** Fails without quoting the file: it may hold a credential. */
export class SettingsFileError extends Error {
  override name = 'SettingsFileError'
}

/** Where saved settings live: the legacy file, or the owner's row in SQLite. */
export interface SettingsSource {
  get(): Settings | undefined
  save(settings: Settings): void
  delete(): void
}

export function serializeSettings(settings: Settings): string {
  return JSON.stringify({ version, ...settings })
}

export function parseSettings(where: string, raw: string, fix = 'fix it or delete it to use the environment only'): Settings {
  const invalid = (why: string) => new SettingsFileError(`The settings ${where} is not valid (${why}); ${fix}.`)
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw invalid('not JSON')
  }
  if (body === null || typeof body !== 'object') throw invalid('not an object')
  const { version: v, provider, model, credentials } = body as Record<string, unknown>
  if (v !== version) throw invalid(`version must be ${version}`)
  if (typeof provider !== 'string' || provider === '') throw invalid('"provider" must be a string')
  if (model !== undefined && typeof model !== 'string') throw invalid('"model" must be a string')
  if (credentials === null || typeof credentials !== 'object' || Array.isArray(credentials)) throw invalid('"credentials" must be an object')
  const checked: Record<string, StoredCredential> = {}
  for (const [id, entry] of Object.entries(credentials as Record<string, unknown>)) {
    const { auth, value } = (entry ?? {}) as Record<string, unknown>
    if (typeof auth !== 'string' || !authForms.has(auth) || typeof value !== 'string' || value === '') throw invalid(`the credential for "${id}" is malformed`)
    checked[id] = { auth: auth as AuthFormId, value }
  }
  return { provider, ...(model !== undefined && { model }), credentials: checked }
}

/**
 * The settings file, `settings.json` in the server's data directory: owner-only (0600), replaced atomically, read once at start.
 * Absent means the environment alone configures the server.
 */
export class SettingsStore implements SettingsSource {
  readonly path: string
  #settings: Settings | undefined

  constructor({ path }: { path: string }) {
    this.path = path
    if (!existsSync(path)) return
    const mode = statSync(path).mode & 0o777
    if (mode !== 0o600) {
      try {
        chmodSync(path, 0o600)
      } catch {
        throw new SettingsFileError(`The settings file ${path} has mode ${mode.toString(8)} and could not be made owner-only (0600); fix its owner or mode.`)
      }
    }
    this.#settings = parseSettings(`file ${path}`, readFileSync(path, 'utf8'))
  }

  get(): Settings | undefined {
    return this.#settings
  }

  /** Writes a temporary file in the same directory with mode 0600, syncs it and renames it over the old one. */
  save(settings: Settings): void {
    const dir = dirname(this.path)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const temporary = join(dir, `.${basename(this.path)}.${crypto.randomUUID()}.tmp`)
    const body = `${JSON.stringify({ version, ...settings }, null, 2)}\n`
    const fd = openSync(temporary, 'wx', 0o600)
    try {
      writeSync(fd, body)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    try {
      chmodSync(temporary, 0o600)
      renameSync(temporary, this.path)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
    const dirFd = openSync(dir, 'r')
    try {
      fsyncSync(dirFd)
    } finally {
      closeSync(dirFd)
    }
    this.#settings = structuredClone(settings)
  }

  delete(): void {
    rmSync(this.path, { force: true })
    this.#settings = undefined
  }
}
