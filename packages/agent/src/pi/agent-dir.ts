import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { isJsonObject } from '../settings/json'
import type { JsonObject } from '../settings/json'
import type { ProviderEdit } from '../settings/input'

/** A file of the agent directory the server cannot use. Names the file, never its content: `models.json` holds keys. */
export class AgentFileError extends Error {
  override name = 'AgentFileError'
}

/** `models.json`: `providers` by Pi provider id, each entry as Pi reads it (`pi docs/models-configuration.md`). */
export type ModelsFile = JsonObject & { providers: Record<string, JsonObject> }

/** `settings.json`: Pi's user settings; the server reads and writes only `defaultProvider` and `defaultModel`. */
export type PiSettingsFile = JsonObject

const modelsSchema = 'https://pi.dev/schemas/models.schema.json'

const settingsSchema = 'https://pi.dev/schemas/settings.schema.json'
/** The configuration files Pi reads only when it starts. `auth.json` is Pi's own credential store, which Pi writes itself. */
const configFiles = ['models.json', 'settings.json'] as const

function isModelsFile(body: JsonObject): body is ModelsFile {
  return isJsonObject(body.providers) && Object.values(body.providers).every(isJsonObject)
}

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
    if (body === undefined) {return { providers: {} }}
    if (!isModelsFile(body)) {
      throw new AgentFileError(`${this.modelsPath} has no "providers" object of provider entries; fix it or remove it.`)
    }
    return body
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
  setProvider(id: string, edit: ProviderEdit): void {
    const models = this.#modelsForWrite()
    const entry = models.providers[id] as JsonObject | undefined
    const next: JsonObject = edit.config === undefined ? { ...entry } : { ...edit.config }
    delete next.apiKey
    const apiKey = edit.apiKey ?? (typeof entry?.apiKey === 'string' ? entry.apiKey : undefined)
    if (apiKey !== undefined) {next.apiKey = apiKey}
    writeJsonFile(this.modelsPath, { ...models, providers: { ...models.providers, [id]: next } })
  }

  /** The top-level `modelOverrides` object, or `{}`. */
  modelOverrides(): JsonObject {
    const value = this.models().modelOverrides
    return isJsonObject(value) ? value : {}
  }

  /** Replaces the top-level `modelOverrides`; an empty object removes it. */
  setModelOverrides(value: JsonObject): void {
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
    if (!Object.hasOwn(models.providers, id)) {return false}
    const { [id]: _removed, ...providers } = models.providers
    writeJsonFile(this.modelsPath, { ...models, providers })
    return true
  }

  setDefaultModel(provider: string, model: string): void {
    const settings = existsSync(this.settingsPath) ? this.settings() : { $schema: settingsSchema }
    writeJsonFile(this.settingsPath, { ...settings, defaultProvider: provider, defaultModel: model })
  }

  /** Sets `modelThinkingLevels["provider/model"]`, the level a new session of that model starts at, as Pi reads it. */
  setModelThinkingLevel(provider: string, model: string, level: string): void {
    const settings = existsSync(this.settingsPath) ? this.settings() : { $schema: settingsSchema }
    const levels = isJsonObject(settings.modelThinkingLevels) ? settings.modelThinkingLevels : {}
    writeJsonFile(this.settingsPath, { ...settings, modelThinkingLevels: { ...levels, [`${provider}/${model}`]: level } })
  }

  /** Literal key and header values of `models.json`, to redact from Pi's error text; `$NAME` and `!command` forms are not secrets. */
  secrets(): Array<string> {
    let models: ModelsFile
    try {
      models = this.models()
    } catch {
      return []
    }
    return Object.values(models.providers).flatMap((entry) => {
      const headers = isJsonObject(entry.headers) ? Object.values(entry.headers) : []
      return [entry.apiKey, ...headers].filter((value): value is string => typeof value === 'string' && value.length >= 8 && !/^[$!]/.test(value))
    })
  }

  #modelsForWrite(): ModelsFile {
    return existsSync(this.modelsPath) ? this.models() : { $schema: modelsSchema, providers: {} }
  }
}

/** The parsed object, or undefined when the file does not exist. */
function readJson(path: string): JsonObject | undefined {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    const code = error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'error'
    if (code === 'ENOENT') {return undefined}
    throw new AgentFileError(`${path} cannot be read (${code}); fix its owner or mode.`)
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new AgentFileError(`${path} is not valid JSON; fix it or remove it.`)
  }
  if (!isJsonObject(body)) {throw new AgentFileError(`${path} is not a JSON object; fix it or remove it.`)}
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
