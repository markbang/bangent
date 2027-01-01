import { ApiError } from '@bangent/internal/http'

export type Sealed = { nonce: ArrayBuffer; ciphertext: ArrayBuffer }
const encoder = new TextEncoder()
const unavailable = () =>
  new ApiError(503, 'unavailable', 'Cannot open saved credentials. Check the private R2 bucket and its original keys.')

/** R2 keys are outside project files, SQL exports and password rotations. Never replace a missing key for live rows. */
export class SecretBox {
  private key?: CryptoKey

  constructor(
    private bucket: R2Bucket,
    private path: string,
    private empty: () => boolean,
  ) {}

  private async loadKey(create = false) {
    if (this.key) {
      return this.key
    }
    try {
      let object = await this.bucket.get(this.path)
      if (!object && create && this.empty()) {
        await this.bucket.put(this.path, crypto.getRandomValues(new Uint8Array(32)), { onlyIf: { etagDoesNotMatch: '*' } })
        object = await this.bucket.get(this.path)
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

  async seal(description: string, value: string): Promise<Sealed> {
    const nonce = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: encoder.encode(description) },
      await this.loadKey(true),
      encoder.encode(value),
    )
    return { nonce: nonce.buffer, ciphertext }
  }

  async open(description: string, row: Sealed): Promise<string> {
    try {
      const bytes = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: row.nonce, additionalData: encoder.encode(description) },
        await this.loadKey(),
        row.ciphertext,
      )
      return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
    } catch {
      throw unavailable()
    }
  }
}
