import type { Database } from 'bun:sqlite'
import { minPasswordLength } from '@bangent/protocol'
import { openDatabase } from '@bangent/internal/database'

export type AuthUser = { id: string; email: string }

export type AuthLimits = {
  /** Failed sign-ins per normalized account inside `windowMs` before further attempts are refused. */
  account: number
  /** Failed sign-ins per client IP inside `windowMs`. */
  ip: number
  windowMs: number
}

export type AuthOptions = {
  /** SQLite file, or `:memory:`. Defaults to `BANGENT_DB` or `<cwd>/.data/bangent.sqlite`. */
  path?: string
  /** A session unused for this long is gone. Default 7 days. */
  idleMs?: number
  /** A session older than this is gone, however active. Default 30 days. */
  absoluteMs?: number
  limits?: Partial<AuthLimits>
  now?: () => number
}

export type IssuedSession = { sessionId: string; csrfToken: string; generation: string; user: AuthUser; maxAgeSeconds: number }

export type LoginResult = { ok: true; session: IssuedSession } | { ok: false; reason: 'invalid' | 'limited' | 'changed' }

export type SetupResult = { ok: true; session: IssuedSession } | { ok: false; reason: 'complete' | 'weak-password' | 'invalid-email' }

export const defaultIdleMs = 7 * 24 * 60 * 60 * 1000
export const defaultAbsoluteMs = 30 * 24 * 60 * 60 * 1000
export const defaultLimits: AuthLimits = { account: 5, ip: 20, windowMs: 15 * 60 * 1000 }
export { minPasswordLength }
const maxPasswordLength = 1024
const maxEmailLength = 254
const emailPattern = /^[^\s@]+@[^\s@]+$/

const hash = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest('hex')
// A separate, non-credential tag for each login, stable across restarts and for already-issued cookies.
const loginGeneration = (sessionId: string) => new Bun.CryptoHasher('sha256', sessionId).update('bangent:login-generation:v1').digest('base64url')
const randomToken = () => crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: 'base64url', omitPadding: true })

export const normalizeEmail = (email: string) => email.trim().toLowerCase()

export function parsePositiveMs(name: string, raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') {return undefined}
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0) {throw new Error(`${name} must be a positive whole number of milliseconds, got "${raw}".`)}
  return value
}

type SessionRow = { user_id: string; email: string; csrf_token: string; created_at: number; last_seen_at: number }

/**
 * The single owner account: the first account made is the owner and closes registration; argon2id passwords, server-side
 * sessions with idle and absolute expiry, and a failed-login limiter. Session ids are stored only as SHA-256 hashes.
 */
export class AuthService {
  readonly #db: Database
  readonly #idleMs: number
  readonly #absoluteMs: number
  readonly #limits: AuthLimits
  readonly #now: () => number
  #dummyHash: Promise<string> | undefined
  #closed = false

  constructor({ path, idleMs = defaultIdleMs, absoluteMs = defaultAbsoluteMs, limits, now = Date.now }: AuthOptions = {}) {
    this.#db = openDatabase(path)
    this.#idleMs = idleMs
    this.#absoluteMs = absoluteMs
    this.#limits = { ...defaultLimits, ...limits }
    this.#now = now
    void this.#dummy()
  }

  setupRequired(): boolean {
    return this.#db.query('SELECT 1 FROM users LIMIT 1').get() === null
  }

  /** The account every `/api` request is served for: the first, and in v0 the only, user. */
  ownerId(): string | undefined {
    return this.owner()?.id
  }

  owner(): AuthUser | undefined {
    return this.#db.query<AuthUser, []>('SELECT user_id AS id, email FROM users ORDER BY created_at, rowid LIMIT 1').get() ?? undefined
  }

  /** Makes the owner account and signs it in, while no account exists; the first to finish wins and closes registration. */
  async setup({ email, password }: { email: unknown; password: unknown }): Promise<SetupResult> {
    if (!this.setupRequired()) {return { ok: false, reason: 'complete' }}
    if (typeof email !== 'string' || normalizeEmail(email).length > maxEmailLength || !emailPattern.test(normalizeEmail(email))) {return { ok: false, reason: 'invalid-email' }}
    if (typeof password !== 'string' || password.length < minPasswordLength || password.length > maxPasswordLength) {return { ok: false, reason: 'weak-password' }}
    const passwordHash = await Bun.password.hash(password, { algorithm: 'argon2id' })
    const userId = `user-${crypto.randomUUID()}`
    const created = this.#db.transaction((): boolean => {
      if (!this.setupRequired()) {return false}
      this.#db.query('INSERT INTO users (user_id, email, password_hash, created_at) VALUES (?, ?, ?, ?)').run(userId, normalizeEmail(email), passwordHash, this.#now())
      for (const table of ['sessions', 'attachments']) {this.#db.query(`UPDATE ${table} SET user_id = ? WHERE user_id IS NULL`).run(userId)}
      return true
    })()
    if (!created) {return { ok: false, reason: 'complete' }}
    return { ok: true, session: this.#issue({ id: userId, email: normalizeEmail(email) }) }
  }

  /** Verifies against a dummy hash when the account does not exist, so neither the time nor the answer tells which part was wrong. */
  async login({ email, password, ip, previous }: { email: unknown; password: unknown; ip: string; previous?: string }): Promise<LoginResult> {
    const account = typeof email === 'string' ? normalizeEmail(email).slice(0, maxEmailLength) : ''
    const keys = [`ip:${ip}`, `account:${account}`]
    if (this.#limited(keys)) {return { ok: false, reason: 'limited' }}
    const candidate = typeof password === 'string' ? password.slice(0, maxPasswordLength) : ''
    const user = account === '' ? null : this.#db.query<{ user_id: string; email: string; password_hash: string }, [string]>('SELECT user_id, email, password_hash FROM users WHERE email = ?').get(account)
    const verified = await Bun.password.verify(candidate, user?.password_hash ?? (await this.#dummy()))
    // Password verification yields to other logins and logout. Only the first replacement may issue cookies.
    return this.#db.transaction((): LoginResult => {
      if (previous !== undefined && !this.authenticate(previous)) {return { ok: false, reason: 'changed' }}
      this.#db.query('DELETE FROM login_failures WHERE at <= ?').run(this.#now() - this.#limits.windowMs)
      if (!user || !verified || candidate === '' || user.user_id !== this.ownerId()) {
        this.#fail(keys)
        return { ok: false, reason: 'invalid' }
      }
      this.#clear(keys)
      if (previous !== undefined) {this.logout(previous)}
      return { ok: true, session: this.#issue({ id: user.user_id, email: user.email }) }
    }).immediate()
  }

  /** Inspect without side effects. Only an accepted request may renew the idle clock. */
  authenticate(sessionId: string | undefined) {
    if (sessionId === undefined || sessionId === '' || sessionId.length > 128) {return undefined}
    const key = hash(sessionId)
    const row = this.#db
      .query<SessionRow, [string]>(
        'SELECT s.user_id, u.email, s.csrf_token, s.created_at, s.last_seen_at FROM auth_sessions s JOIN users u ON u.user_id = s.user_id WHERE s.session_hash = ?',
      )
      .get(key)
    if (!row) {return undefined}
    const now = this.#now()
    if (now - row.last_seen_at >= this.#idleMs || now - row.created_at >= this.#absoluteMs) {return undefined}
    return {
      user: { id: row.user_id, email: row.email },
      csrfToken: row.csrf_token,
      generation: loginGeneration(sessionId),
      touch: () => {
        if (now - row.last_seen_at >= 60_000) {this.#db.query('UPDATE auth_sessions SET last_seen_at = ? WHERE session_hash = ?').run(now, key)}
      },
    }
  }

  logout(sessionId: string): void {
    this.#db.query('DELETE FROM auth_sessions WHERE session_hash = ?').run(hash(sessionId))
  }

  close(): void {
    if (this.#closed) {return}
    this.#closed = true
    this.#db.close()
  }

  #issue(user: AuthUser): IssuedSession {
    const sessionId = randomToken()
    const csrfToken = randomToken()
    const now = this.#now()
    this.#db.query('DELETE FROM auth_sessions WHERE user_id = ? AND (last_seen_at <= ? OR created_at <= ?)').run(user.id, now - this.#idleMs, now - this.#absoluteMs)
    this.#db.query('INSERT INTO auth_sessions (session_hash, user_id, csrf_token, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').run(hash(sessionId), user.id, csrfToken, now, now)
    return { sessionId, csrfToken, generation: loginGeneration(sessionId), user, maxAgeSeconds: Math.floor(this.#absoluteMs / 1000) }
  }

  #limited(keys: Array<string>): boolean {
    const since = this.#now() - this.#limits.windowMs
    const count = this.#db.query<{ n: number }, [string, number]>('SELECT count(*) AS n FROM login_failures WHERE key = ? AND at > ?')
    return keys.some((key) => (count.get(key, since)?.n ?? 0) >= (key.startsWith('ip:') ? this.#limits.ip : this.#limits.account))
  }

  #fail(keys: Array<string>): void {
    const insert = this.#db.query('INSERT INTO login_failures (key, at) VALUES (?, ?)')
    const now = this.#now()
    for (const key of keys) {insert.run(key, now)}
  }

  #clear(keys: Array<string>): void {
    const remove = this.#db.query('DELETE FROM login_failures WHERE key = ?')
    for (const key of keys) {remove.run(key)}
  }

  #dummy(): Promise<string> {
    this.#dummyHash ??= Bun.password.hash(randomToken(), { algorithm: 'argon2id' })
    return this.#dummyHash
  }
}
