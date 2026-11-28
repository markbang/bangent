import { apiFetch } from '../api-fetch'

export class AuthApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Login and setup answer 401 for a wrong password or token: that is the form's error, not a lost session. */
async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (response.ok) return
  const error = (await response.json().catch(() => null)) as { error?: { message?: string } } | null
  throw new AuthApiError(response.status, error?.error?.message ?? `The server answered ${response.status}.`)
}

export const login = (email: string, password: string) => post('/api/auth/login', { email, password })

export const setup = (token: string, email: string, password: string) => post('/api/auth/setup', { token, email, password })

/** Ends the session on the server, then leaves for the sign-in page. */
export async function signOut(): Promise<void> {
  await apiFetch('/api/auth/logout', { method: 'POST' })
  window.location.replace('/login')
}

export async function setupRequired(): Promise<boolean> {
  const response = await fetch('/api/auth/state', { credentials: 'same-origin' })
  return ((await response.json()) as { setupRequired: boolean }).setupRequired
}

/** Whether this browser has a live session, without leaving the page when it has none. */
export async function signedIn(): Promise<boolean> {
  return (await fetch('/api/auth/me', { credentials: 'same-origin' })).ok
}

/** `next` from the URL when it is a path on this origin; else the app. */
export function nextPath(search: string): string {
  const next = new URLSearchParams(search).get('next')
  if (next === null || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/'
  const path = next.split(/[?#]/)[0]
  return path === '/login' || path === '/setup' ? '/' : next
}
