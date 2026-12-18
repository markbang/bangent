import { ApiError, createClient } from '@bangent/sdk'
import { api } from '../api'
import { currentLogin, loginEnded } from '../api-fetch'

/** Plain `fetch`: login answers 401 for a wrong password, which is the form's error, not a lost session. */
const { auth } = createClient()

export const login = async (email: string, password: string) => void (await auth.login({ email, password }))

export const setup = async (email: string, password: string) => void (await auth.setup({ email, password }))

/** Ends the session on the server, then leaves for the sign-in page. */
export async function signOut(): Promise<void> {
  window.dispatchEvent(new Event(loginEnded))
  await api.auth.logout().catch((error: unknown) => {
    if (!(error instanceof ApiError)) {throw error}
  })
  window.location.replace('/login')
}

export const setupRequired = async () => (await auth.state()).setupRequired

let owner: (() => boolean) | undefined
let readingScope: string | undefined

export const ownerReadingScope = () => readingScope

async function ownerFingerprint(email: string): Promise<string | undefined> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** True once this page has confirmed its session, so a page can render for the owner without waiting a turn. */
export const knownOwner = () => owner?.() ?? false

/** Confirm the owner for this login only, without redirecting guests. */
export async function signedIn(): Promise<boolean> {
  if (knownOwner()) {return true}
  const sameLogin = currentLogin()
  try {
    const { user } = await auth.me()
    const scope = await ownerFingerprint(user.email).catch(() => undefined)
    if (!sameLogin()) {return false}
    readingScope = scope
    owner = sameLogin
    return true
  } catch (error) {
    if (error instanceof ApiError) {return false}
    throw error
  }
}

/** `next` from the URL when it is a path on this origin; else the app. */
export function nextPath(search: string): string {
  const next = new URLSearchParams(search).get('next')
  if (next === null || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) {return '/'}
  const path = next.split(/[?#]/)[0]
  return path === '/login' || path === '/setup' ? '/' : next
}
