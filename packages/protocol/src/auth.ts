export const sessionCookie = 'bangent_session'
export const csrfCookie = 'bangent_csrf'
/** Every state-changing request outside login and setup carries the session's CSRF token here, equal to `csrfCookie`. */
export const csrfHeader = 'x-csrf-token'

export const minPasswordLength = 8

/** Compares two byte strings without returning early on the first differing byte. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {return false}
  let difference = 0
  for (let index = 0; index < a.length; index += 1) {difference |= a[index] ^ b[index]}
  return difference === 0
}

export type Credentials = { email: string; password: string }

export type AuthState = { setupRequired: boolean }

/** The answer of setup, login and `GET /api/auth/me`. */
export type SignedIn = { user: { email: string } }
