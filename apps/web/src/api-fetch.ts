import { csrfCookie, csrfHeader, paths } from '@bangent/protocol'

export const loginEnded = 'bangent:login-ended'

const stateChanging = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function readCookie(name: string): string | undefined {
  for (const part of document.cookie.split(';')) {
    const at = part.indexOf('=')
    if (at !== -1 && part.slice(0, at).trim() === name) {return decodeURIComponent(part.slice(at + 1).trim())}
  }
  return undefined
}

/** A change of login in another tab replaces the session-bound cookie, even for the same owner. */
export function currentLogin(): () => boolean {
  const initial = typeof document === 'undefined' ? undefined : readCookie(csrfCookie)
  return () => initial !== undefined && readCookie(csrfCookie) === initial
}

/** A document never adopts a replacement login. Its caches, streams and outstanding callbacks all retire together. */
const token = typeof window === 'undefined' ? undefined : readCookie(csrfCookie)
export const hasLogin = Boolean(token)
const lifetime = new AbortController()
let permission: AbortController | undefined
export const loginChanged = 'bangent:login-changed'
export const loginRequired = 'bangent:login-required'

/** A different, non-reusable check per history entry. Never put a cookie or owner identifier in history. */
export async function loginCheckForEntry(key: string): Promise<string> {
  const input = new TextEncoder().encode(`bangent:history:${key}:${token}`)
  const digest = await crypto.subtle.digest('SHA-256', input)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function originalLogin(): boolean {
  return token !== undefined && token === readCookie(csrfCookie)
}

/** The one write allowed after retirement. The server checks this document's token even if cookies change in flight. */
export async function revokeLogin(signal: AbortSignal): Promise<boolean> {
  if (!token || !originalLogin() || !lifetime.signal.aborted) {return false}
  const response = await fetch(paths.revokeLogin, {
    method: 'POST', credentials: 'same-origin', redirect: 'error', headers: { [csrfHeader]: token }, signal,
  })
  if (response.status !== 200 && response.status !== 401) {return false}
  const result: unknown = await response.json()
  if (!result || typeof result !== 'object') {return false}
  if (response.status === 200) {return 'revoked' in result && result.revoked === true}
  return 'error' in result && !!result.error && typeof result.error === 'object' && 'code' in result.error && result.error.code === 'unauthorized'
}

export function sameDocumentLogin(): boolean {
  if (lifetime.signal.aborted) {return false}
  if (token === readCookie(csrfCookie)) {return true}
  window.dispatchEvent(new Event(loginChanged))
  return false
}

export function lockWorkspace(): void {
  permission?.abort()
  permission = undefined
}

export function retireWorkspace(): void {
  lockWorkspace()
  lifetime.abort()
  window.dispatchEvent(new Event(loginEnded))
}

export function unlockWorkspace(): void {
  permission = new AbortController()
}

/** Capture once for a whole action, including uploads and retries. A later confirmation cannot resume that action. */
export function actionSignal(): AbortSignal {
  if (typeof window === 'undefined') {return lifetime.signal}
  return permission && sameDocumentLogin() ? permission.signal : AbortSignal.abort()
}

function requireLogin() {
  if (typeof window !== 'undefined' && (!sameDocumentLogin() || !token)) {throw new DOMException('Login changed', 'AbortError')}
}

/** Only a same-login draft may finish saving while the page is leaving. */
export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const request = typeof input === 'object' && 'method' in input ? input : undefined
  const method = (init.method ?? request?.method ?? 'GET').toUpperCase()
  const headers = new Headers(init.headers ?? request?.headers)
  requireLogin()
  if (stateChanging.has(method)) {
    if (!(method === 'PUT' && typeof input === 'string' && input.endsWith('/draft'))) {actionSignal().throwIfAborted()}
    if (token !== undefined) {headers.set(csrfHeader, token)}
  }
  const source = init.signal ?? request?.signal
  let signal = source
  if (input !== paths.logout) {
    if (!source) {signal = lifetime.signal}
    else if (typeof AbortSignal.any === 'function') {signal = AbortSignal.any([source, lifetime.signal])}
  }
  const response = await fetch(input, { ...init, headers, signal, credentials: 'same-origin' })
  if (input === paths.logout || typeof window === 'undefined') {return response}
  requireLogin()
  if (response.status === 401) {window.dispatchEvent(new Event(loginChanged))}
  if (response.status === 403) {window.dispatchEvent(new Event(loginRequired))}
  // Some browsers expose an empty stream even for a status that forbids a response body.
  if (!response.body || response.status === 204 || response.status === 205 || response.status === 304) {return response}
  // Headers can arrive well before the body, especially for event streams and file previews.
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, stream) {
      requireLogin()
      stream.enqueue(chunk)
    },
  }))
  return new Response(body, { status: response.status, headers: response.headers })
}
