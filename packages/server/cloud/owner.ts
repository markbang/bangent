import { ApiError } from '@bangent/internal/http'
import { constantTimeEqual, ownerMinPasswordLength } from '@bangent/protocol'
import type { Env } from './env'

const encode = new TextEncoder()
const iterations = 600_000

type StoredOwner = { email: string; salt: string; rounds: number; digest: string }
type Owner = StoredOwner | { email: string; password: string }
type Account = { owner?: Owner; setupToken?: string }

export function setupComplete() {
  return new ApiError(409, 'setup-complete', 'This server already has its account. Sign in instead.')
}

export function deployment(sql: SqlStorage, env: Env): Account {
  sql.exec(`CREATE TABLE IF NOT EXISTS owner_account(
    id INTEGER PRIMARY KEY CHECK(id=1), email TEXT, salt TEXT, rounds INTEGER, digest TEXT)`)
  const email = env.BANGENT_OWNER_EMAIL?.trim().toLowerCase()
  const password = env.BANGENT_OWNER_PASSWORD
  if (email?.includes('@') && password && password.length >= ownerMinPasswordLength) {
    // An empty singleton seals setup even after the deployment credentials are removed.
    sql.exec(`INSERT INTO owner_account(id) VALUES(1) ON CONFLICT(id) DO UPDATE SET
      email=NULL,salt=NULL,rounds=NULL,digest=NULL WHERE email IS NOT NULL`)
    return { owner: { email, password } }
  }
  if (env.BANGENT_OWNER_EMAIL !== undefined || password !== undefined) {
    return {}
  }
  const row = sql.exec<StoredOwner>('SELECT email,salt,rounds,digest FROM owner_account WHERE id=1').toArray()[0]
  if (row) {
    return row.email && row.salt && row.rounds && row.digest ? { owner: row } : {}
  }
  // A pre-migration site may already have data but no longer have its original secrets.
  if (sql.exec(`SELECT 1 WHERE EXISTS(SELECT 1 FROM logins) OR EXISTS(SELECT 1 FROM chats)
    OR EXISTS(SELECT 1 FROM settings) OR EXISTS(SELECT 1 FROM projects WHERE name!='Home')
    OR EXISTS(SELECT 1 FROM briefs) OR EXISTS(SELECT 1 FROM preferences) OR EXISTS(SELECT 1 FROM removed)
    OR EXISTS(SELECT 1 FROM memories) OR EXISTS(SELECT 1 FROM uploads) OR EXISTS(SELECT 1 FROM usage)`).toArray().length) {
    sql.exec('INSERT INTO owner_account(id) VALUES(1)')
    return {}
  }
  const setupToken = env.BANGENT_SETUP_TOKEN
  if (!setupToken || !/^[!-~]{32,256}$/.test(setupToken) || new Set(setupToken).size < 10 || /^(.+)\1+$/.test(setupToken)) {
    return {}
  }
  return { setupToken }
}

async function derive(password: string, salt: string, rounds: number) {
  const key = await crypto.subtle.importKey('raw', encode.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: Uint8Array.fromHex(salt), iterations: rounds, hash: 'SHA-256' },
    key,
    256,
  )
  return new Uint8Array(bits).toHex()
}

export async function enroll(token: string | undefined, input: unknown, email: unknown, password: unknown): Promise<StoredOwner> {
  if (!token || typeof input !== 'string' || !constantTimeEqual(encode.encode(token), encode.encode(input))) {
    throw new ApiError(403, 'invalid-credentials', 'The setup token is incorrect.')
  }
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (normalized.length > 254 || !/^[^\s@\p{C}]+@[^\s@\p{C}]+$/u.test(normalized)) {
    throw new ApiError(400, 'invalid-setup', 'Enter an email address.')
  }
  if (typeof password !== 'string' || password.length > 1024 || Array.from(password).length < ownerMinPasswordLength || !password.trim()) {
    throw new ApiError(400, 'invalid-setup', 'Use a password of 16 to 1024 characters.')
  }
  const salt = crypto.getRandomValues(new Uint8Array(32)).toHex()
  return { email: normalized, salt, rounds: iterations, digest: await derive(password, salt, iterations) }
}

export function claim(sql: SqlStorage, owner: StoredOwner) {
  const result = sql.exec(
    'INSERT OR IGNORE INTO owner_account(id,email,salt,rounds,digest) VALUES(1,?,?,?,?)',
    owner.email,
    owner.salt,
    owner.rounds,
    owner.digest,
  )
  if (!result.rowsWritten) {
    throw setupComplete()
  }
}

export async function accepts(owner: Owner, email: unknown, password: unknown) {
  if (typeof email !== 'string' || typeof password !== 'string') {
    return false
  }
  const expected = 'password' in owner ? owner.password : owner.digest
  const candidate = 'password' in owner ? password : await derive(password, owner.salt, owner.rounds)
  return constantTimeEqual(encode.encode(expected), encode.encode(candidate)) && email.trim().toLowerCase() === owner.email
}

export async function sessionKey(owner: Owner, id: string) {
  const secret = 'password' in owner ? owner.password : owner.digest
  const key = await crypto.subtle.importKey('raw', encode.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encode.encode(`${owner.email}:${id}`))).toHex()
}
