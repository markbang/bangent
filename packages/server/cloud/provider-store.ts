import { ApiError } from '@bangent/internal/http'
import type { ManagedProvider } from '@bangent/protocol'
import type { CustomProvider } from './env'

type Encrypted = { description: string; nonce: ArrayBuffer; ciphertext: ArrayBuffer }
type Credentials = Pick<CustomProvider, 'apiKey' | 'headers'>
const encoder = new TextEncoder()
const keyPath = 'private/provider-key-v1'
const unavailable = () =>
  new ApiError(503, 'unavailable', 'Cannot open provider credentials. Check the private R2 bucket and its original key.')
const changed = () => new ApiError(409, 'invalid-settings', 'Provider settings changed. Reload before editing.')

function describe(row: Pick<Encrypted, 'description'>): ManagedProvider {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only save() writes this metadata.
  return JSON.parse(row.description) as ManagedProvider
}

/** The catalog only needs public metadata. The separate R2 key is not part of a project, a SQL export or a password rotation. */
export class ProviderStore {
  private key?: CryptoKey

  constructor(
    private sql: SqlStorage,
    private bucket: R2Bucket,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,description TEXT NOT NULL,nonce BLOB NOT NULL,ciphertext BLOB NOT NULL)`)
  }

  list() {
    return this.sql.exec<{ description: string }>('SELECT description FROM providers ORDER BY rowid').toArray().map(describe)
  }

  get revision() {
    return this.list()
      .map((p) => p.revision)
      .join('.')
  }

  private async loadKey(create = false) {
    if (this.key) {
      return this.key
    }
    try {
      let object = await this.bucket.get(keyPath)
      if (!object && create && !this.list().length) {
        await this.bucket.put(keyPath, crypto.getRandomValues(new Uint8Array(32)), { onlyIf: { etagDoesNotMatch: '*' } })
        object = await this.bucket.get(keyPath)
      }
      if (!object || object.size !== 32) {
        throw unavailable()
      }
      this.key = await crypto.subtle.importKey('raw', await object.arrayBuffer(), 'AES-GCM', false, ['encrypt', 'decrypt'])
      return this.key
    } catch {
      throw unavailable()
    }
  }

  private async open(row: Encrypted): Promise<CustomProvider> {
    try {
      const bytes = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: row.nonce, additionalData: encoder.encode(row.description) },
        await this.loadKey(),
        row.ciphertext,
      )
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Authenticated ciphertext produced by save() for this exact descriptor.
      const { apiKey, headers } = JSON.parse(new TextDecoder().decode(bytes)) as Credentials
      const { id, config } = describe(row)
      return { id, ...config, apiKey, headers }
    } catch {
      throw unavailable()
    }
  }

  async snapshot() {
    const entries = this.sql.exec<Encrypted>('SELECT description,nonce,ciphertext FROM providers ORDER BY rowid').toArray()
    const revision = entries.map((row) => describe(row).revision).join('.')
    const providers = await Promise.all(entries.map((row) => this.open(row)))
    if (revision !== this.revision) {
      throw changed()
    }
    return { revision, providers }
  }

  async previous(id: string, revision: unknown) {
    const row = this.sql.exec<Encrypted>('SELECT description,nonce,ciphertext FROM providers WHERE id=?', id).toArray()[0]
    if (!row || describe(row).revision !== revision) {
      throw changed()
    }
    const provider = await this.open(row)
    this.check(id, revision)
    return provider
  }

  private check(id: string, revision: unknown) {
    const list = this.list()
    if (list.find((item) => item.id === id)?.revision !== revision) {
      throw changed()
    }
    return list.filter((item) => item.id !== id)
  }

  async save(provider: CustomProvider, previous: unknown) {
    const { id, apiKey, headers, name, api, baseUrl, models } = provider
    const publicInfo: ManagedProvider = {
      id,
      managed: true,
      key: true,
      revision: crypto.randomUUID(),
      config: { name, api, baseUrl, models },
      headerNames: Object.keys(headers),
    }
    const description = JSON.stringify(publicInfo)
    const nonce = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: encoder.encode(description) },
      await this.loadKey(true),
      encoder.encode(JSON.stringify({ apiKey, headers })),
    )
    // No await between the revision check and the write: a slow encryption must never undo a deletion.
    const others = this.check(id, previous)
    if (others.length >= 32 || others.some((item) => item.config.name.toLowerCase() === name.toLowerCase())) {
      throw new ApiError(400, 'invalid-settings', 'Use a unique provider name. Up to 32 providers are supported.')
    }
    this.sql.exec(
      `INSERT INTO providers VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      description=excluded.description,nonce=excluded.nonce,ciphertext=excluded.ciphertext`,
      id,
      description,
      nonce.buffer,
      ciphertext,
    )
  }

  remove(id: string, tag: string | undefined) {
    const provider = this.list().find((item) => item.id === id)
    if (!provider || tag !== `"${provider.revision}"`) {
      throw changed()
    }
    this.sql.exec('DELETE FROM providers WHERE id=?', id)
  }
}
