import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { paths } from '@bangent/protocol'

const equal = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())

/** The extension acts for the owner. A command gets a distinct bearer for reading or messaging its own Chat. */
export class PlatformAccess {
  readonly #key: string

  constructor(configured?: string) {
    this.#key = configured || randomBytes(32).toString('base64url')
    if (!/^[\u0021-\u007e]{16,}$/.test(this.#key)) {throw new Error('BANGENT_API_KEY must contain at least 16 printable non-space ASCII characters.')}
  }

  get ownerKey(): string { return this.#key }

  sessionKey(id: string): string {
    return `${id}.${createHmac('sha256', this.#key).update(`sandbox:${id}`).digest('base64url')}`
  }

  allows(key: string, method: string, path: string): boolean {
    if (equal(key, this.#key)) {
      return !path.startsWith('/api/auth/') && !/^\/api\/sessions\/[^/]+\/(?:trust|ui)(?:\/|$)/.test(path)
    }
    const id = key.split('.', 1)[0]
    if (!id || !equal(key, this.sessionKey(id))) {return false}
    return method === 'GET' && (path === paths.session(id) || path === paths.models(id) || path === paths.commands(id)) || method === 'POST' && path === paths.prompt(id)
  }
}
