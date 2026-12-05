import { constantTimeEqual, paths } from '@bangent/protocol'

const digest = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest()
const equal = (a: string, b: string) => constantTimeEqual(digest(a), digest(b))

/** The extension acts for the owner. A command gets a distinct bearer for reading or messaging its own Chat. */
export class PlatformAccess {
  readonly #key: string

  constructor(configured?: string) {
    this.#key = configured || crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: 'base64url', omitPadding: true })
    if (!/^[\u0021-\u007e]{16,}$/.test(this.#key)) {throw new Error('BANGENT_API_KEY must contain at least 16 printable non-space ASCII characters.')}
  }

  get ownerKey(): string { return this.#key }

  sessionKey(id: string): string {
    return `${id}.${new Bun.CryptoHasher('sha256', this.#key).update(`sandbox:${id}`).digest('base64url')}`
  }

  allows(key: string, method: string, path: string): boolean {
    if (equal(key, this.#key)) {
      return !path.startsWith('/api/auth/') && !/^\/api\/sessions\/[^/]+\/(?:trust|ui|search)(?:\/|$)/.test(path)
    }
    const id = key.split('.', 1)[0]
    if (!id || !equal(key, this.sessionKey(id))) {return false}
    return method === 'GET' && (path === paths.session(id) || path === paths.models(id) || path === paths.commands(id)) || method === 'POST' && path === paths.prompt(id)
  }
}
