import { Database } from 'bun:sqlite'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fallbackTitleFromJson } from './title'

const migrationsDir = join(import.meta.dir, 'migrations')

export function defaultDatabasePath(): string {
  return process.env.BANGENT_DB ?? join(process.cwd(), '.data', 'bangent.sqlite')
}

/** Opens the database, creating its directory, and applies pending migrations. */
export function openDatabase(path: string = defaultDatabasePath()): Database {
  if (path !== ':memory:') {mkdirSync(dirname(resolve(path)), { recursive: true })}
  const db = new Database(path, { create: true, strict: true })
  db.run('PRAGMA busy_timeout = 5000')
  db.run('PRAGMA journal_mode = WAL')
  db.run('PRAGMA foreign_keys = ON')
  if (path !== ':memory:') {ownerOnly(path)}
  migrate(db)
  return db
}

/** The database holds password hashes and saved credentials: owner-only, with its WAL and shared-memory files. */
function ownerOnly(path: string): void {
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    if (existsSync(file)) {chmodSync(file, 0o600)}
  }
}

type Migration = { version: number; file: string }

function listMigrations(): Array<Migration> {
  const files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
  return files.map((file, index) => {
    const version = Number(/^(\d{4})-/.exec(file)?.[1])
    if (version !== index + 1) {
      throw new Error(`Migration ${file} in ${migrationsDir} must be numbered ${String(index + 1).padStart(4, '0')}-<name>.sql.`)
    }
    return { version, file }
  })
}

/** Forward-only: applies every migration newer than PRAGMA user_version, each in its own transaction. */
export function migrate(db: Database): void {
  db.function('bangent_title_from_messages', { deterministic: true }, (raw: unknown) => fallbackTitleFromJson(raw))
  const migrations = listMigrations()
  const versionOf = () => db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0
  const current = versionOf()
  const latest = migrations.length
  if (current > latest) {
    throw new Error(`Database is at schema version ${current}, newer than the latest migration ${latest}. Upgrade the server.`)
  }
  for (const { version, file } of migrations.slice(current)) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8')
    db.transaction(() => {
      if (versionOf() >= version) {return}
      db.run(sql)
      db.run(`PRAGMA user_version = ${version}`)
    }).immediate()
  }
}
