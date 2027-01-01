export const sessionCookie = 'bangent_session'
export const csrfCookie = 'bangent_csrf'
/** Cookie-authenticated writes send both this session's CSRF token and the generation bound at sign-in or bootstrap. */
export const csrfHeader = 'x-csrf-token'
export const loginGenerationHeader = 'x-bangent-login-generation'
export const loginConflictHeader = 'x-bangent-login-conflict'

export const minPasswordLength = 8
export const ownerMinPasswordLength = 16

/** Compares two byte strings without returning early on the first differing byte. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {return false}
  let difference = 0
  for (let index = 0; index < a.length; index += 1) {difference |= a[index] ^ b[index]}
  return difference === 0
}

export type Credentials = { email: string; password: string }

export type SetupCredentials = Credentials & { setupToken?: string }

export type AuthState = { setupRequired: boolean; setupTokenRequired?: boolean }

/** The answer of setup, login and `GET /api/auth/me`. */
export type SignedIn = { user: { email: string } }
