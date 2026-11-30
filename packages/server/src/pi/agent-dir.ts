import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

/** A file of the agent directory the server cannot use. Names the file, never its content: `models.json` holds keys. */
export class AgentFileError extends Error {
  override name = 'AgentFileError'
}

type Json = Record<string, unknown>

/** `models.json`: `providers` by Pi provider id, each entry as Pi reads it (`pi docs/models-configuration.md`). */
export type ModelsFile = Json & { providers: Record<string, Json> }

/** `settings.json`: Pi's user settings; the server reads and writes only `defaultProvider` and `defaultModel`. */
export type PiSettingsFile = Json & { defaultProvider?: unknown; defaultModel?: unknown }

const modelsSchema = 'https://pi.dev/schemas/models.schema.json'

const settingsSchema = 'https://pi.dev/schemas/settings.schema.json'
/** The configuration files Pi reads only when it starts. `auth.json` is Pi's own credential store, which Pi writes itself. */
const configFiles = ['models.json', 'settings.json'] as const

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Changes when the file or directory at `path` is written, replaced, created or removed; a directory, when an entry is added or removed. */
export function fileStamp(path: string): string {
  try {
    const stat = statSync(path, { bigint: true })
    return `${stat.ino}:${stat.size}:${stat.mtimeNs}`
  } catch {
    return '-'
  }
}

/**
 * Pi's agent directory, `PI_CODING_AGENT_DIR` of every Pi the server starts. Pi owns the meaning of its files; the server reads
 * them to report, and changes one provider entry or the default model at a time, keeping every other field.
 */
export class AgentDir {
  readonly path: string

  constructor(path: string) {
    this.path = resolve(path)
    mkdirSync(this.path, { recursive: true, mode: 0o700 })
  }

  get modelsPath(): string {
    return join(this.path, 'models.json')
  }

  get settingsPath(): string {
    return join(this.path, 'settings.json')
  }

  /** Changes whenever `models.json` or `settings.json` is written, replaced, created or removed. */
  version(): string {
    return configFiles.map((name) => fileStamp(join(this.path, name))).join('|')
  }

  /** `{ providers: {} }` when there is no file. */
  models(): ModelsFile {
    const body = readJson(this.modelsPath)
    if (body === undefined) return { providers: {} }
    if (!isObject(body.providers) || !Object.values(body.providers).every(isObject)) {
      throw new AgentFileError(`${this.modelsPath} has no "providers" object of provider entries; fix it or remove it.`)
    }
    return body as ModelsFile
  }

  settings(): PiSettingsFile {
    return readJson(this.settingsPath) ?? {}
  }

  /** Sets `providers[id].apiKey`, keeping the entry's other fields and every other provider. */
  setApiKey(id: string, apiKey: string): void {
    this.setProvider(id, { apiKey })
  }

  /**
   * Sets `providers[id]` from Pi's provider entry, keeping the other providers. `config` replaces the entry without its
   * `apiKey`; an omitted `config` keeps the entry, and an omitted `apiKey` keeps the stored key.
   */
  setProvider(id: string, edit: { apiKey?: string; config?: Record<string, unknown> }): void {
    const models = this.#modelsForWrite()
    const entry = models.providers[id] as Json | undefined
    const next: Json = edit.config === undefined ? { ...entry } : { ...edit.config }
    delete next.apiKey
    const apiKey = edit.apiKey ?? (typeof entry?.apiKey === 'string' ? entry.apiKey : undefined)
    if (apiKey !== undefined) next.apiKey = apiKey
    writeJsonFile(this.modelsPath, { ...models, providers: { ...models.providers, [id]: next } })
  }

  /** The top-level `modelOverrides` object, or `{}`. */
  modelOverrides(): Record<string, unknown> {
    const value = this.models().modelOverrides
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  }

  /** Replaces the top-level `modelOverrides`; an empty object removes it. */
  setModelOverrides(value: Record<string, unknown>): void {
    const models = this.#modelsForWrite()
    if (Object.keys(value).length === 0) {
      const { modelOverrides: _removed, ...rest } = models
      writeJsonFile(this.modelsPath, rest)
      return
    }
    writeJsonFile(this.modelsPath, { ...models, modelOverrides: value })
  }

  /** Removes `providers[id]`. False if there was none. */
  removeProvider(id: string): boolean {
    const models = this.models()
    if (!Object.hasOwn(models.providers, id)) return false
    const { [id]: _removed, ...providers } = models.providers
    writeJsonFile(this.modelsPath, { ...models, providers })
    return true
  }

  setDefaultModel(provider: string, model: string): void {
    const settings = existsSync(this.settingsPath) ? this.settings() : { $schema: settingsSchema }
    writeJsonFile(this.settingsPath, { ...settings, defaultProvider: provider, defaultModel: model })
  }

  /** Literal key and header values of `models.json`, to redact from Pi's error text; `$NAME` and `!command` forms are not secrets. */
  secrets(): string[] {
    let models: ModelsFile
    try {
      models = this.models()
    } catch {
      return []
    }
    return Object.values(models.providers).flatMap((entry) => {
      const headers = isObject(entry.headers) ? Object.values(entry.headers) : []
      return [entry.apiKey, ...headers].filter((value): value is string => typeof value === 'string' && value.length >= 8 && !/^[$!]/.test(value))
    })
  }

  #modelsForWrite(): ModelsFile {
    return existsSync(this.modelsPath) ? this.models() : { $schema: modelsSchema, providers: {} }
  }
}

/** The parsed object, or undefined when the file does not exist. */
function readJson(path: string): Json | undefined {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new AgentFileError(`${path} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'}); fix its owner or mode.`)
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new AgentFileError(`${path} is not valid JSON; fix it or remove it.`)
  }
  if (!isObject(body)) throw new AgentFileError(`${path} is not a JSON object; fix it or remove it.`)
  return body
}

/** Owner-only (0600): a temporary file in the same directory, synced, then renamed over the old one, and the directory synced. */
export function writeJsonFile(path: string, value: unknown): void {
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temporary = join(dir, `.${basename(path)}.${crypto.randomUUID()}.tmp`)
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    writeSync(fd, `${JSON.stringify(value, null, 2)}\n`)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  try {
    chmodSync(temporary, 0o600)
    renameSync(temporary, path)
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
}
