import { ApiError, createClient } from '@bangent/sdk'
import { createContext } from 'react'
import { api } from '../api'
import { retireWorkspace } from '../api-fetch'

/** Plain `fetch`: login answers 401 for a wrong password, which is the form's error, not a lost session. */
const { auth } = createClient({ fetch: (url, init) => fetch(url, { ...init, cache: 'no-store' }) })

export const login = async (email: string, password: string) => void (await auth.login({ email, password }))

export const setup = async (email: string, password: string) => void (await auth.setup({ email, password }))

/** Ends the session on the server, then leaves for the sign-in page. */
export async function signOut(): Promise<void> {
  const request = api.auth.logout()
  retireWorkspace()
  await request.catch((error: unknown) => {
    if (!(error instanceof ApiError)) {throw error}
  })
  window.location.replace('/login')
}

export const setupRequired = async () => (await auth.state()).setupRequired

export type Viewer = { kind: 'owner'; readingScope: string | undefined } | { kind: 'guest' }
export const ViewerContext = createContext<Viewer | undefined>(undefined)

async function ownerFingerprint(email: string): Promise<string | undefined> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A failed check is not a guest login, nor permission to keep using an earlier answer. */
export async function identify(signal: AbortSignal): Promise<Viewer> {
  try {
    const { user } = await auth.me({ signal })
    if (!user.email || typeof user.email !== 'string') {throw new Error('Invalid login response')}
    return { kind: 'owner', readingScope: await ownerFingerprint(user.email).catch(() => undefined) }
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {return { kind: 'guest' }}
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
