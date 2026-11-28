export const sessionCookie = 'bangent_session'
export const csrfCookie = 'bangent_csrf'
/** Every state-changing request outside login and setup carries the session's CSRF token here, equal to `csrfCookie`. */
export const csrfHeader = 'x-csrf-token'

export const minPasswordLength = 8

export type Credentials = { email: string; password: string }

export type AuthState = { setupRequired: boolean }

/** The answer of setup, login and `GET /api/auth/me`. */
export type SignedIn = { user: { email: string } }
