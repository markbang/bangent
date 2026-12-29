import { csrfCookie, csrfHeader, paths } from '@bangent/protocol'

export const loginEnded = 'bangent:login-ended'
export const loginConflict = 'bangent:login-conflict'
const generationHeader = 'x-bangent-login-generation'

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
  return () => !lifetime.signal.aborted && originalLogin()
}

/** A document never adopts a replacement login. Its caches, streams and outstanding callbacks all retire together. */
const token = typeof window === 'undefined' ? undefined : readCookie(csrfCookie)
export const hasLogin = Boolean(token)
let generation: string | undefined
const lifetime = new AbortController()
let permission: AbortController | undefined
export const loginChanged = 'bangent:login-changed'
export const loginRequired = 'bangent:login-required'

/** Buffered reads can outlive a temporary lock, but not their component or the document's login. */
export function readAborted(signal?: AbortSignal): boolean {
  return lifetime.signal.aborted || signal?.aborted === true
}

/** A different, non-reusable check per history entry. Never put a cookie or owner identifier in history. */
export async function loginCheckForEntry(key: string): Promise<string> {
  if (!generation) {throw new Error('Unverified login')}
  return fingerprint(`bangent:history:${key}:${token}:${generation}`)
}

export async function fingerprint(value: string): Promise<string> {
  const input = new TextEncoder().encode(value)
  const digest = await crypto.subtle.digest('SHA-256', input)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function csrfValue() {
  return readCookie(csrfCookie)
}

export function readingScope() {
  return fingerprint(`bangent:reading:${token}`)
}

export function originalLogin(): boolean {
  return token !== undefined && token === readCookie(csrfCookie)
}

export function lockForConflict() {
  retireWorkspace()
  window.dispatchEvent(new Event(loginConflict))
}

export function conflict(): never {
  lockForConflict()
  throw new DOMException('Login changed', 'AbortError')
}

function checkConflict(response: Response) {
  if (response.status === 409 && response.headers.get('x-bangent-login-conflict') === '1') {conflict()}
}

export function responseGeneration(response: Response): string {
  const value = response.headers.get(generationHeader)
  if (!value || !/^[A-Za-z0-9_-]{22,86}$/.test(value)) {conflict()}
  return value
}

export function bindLogin(value: string) {
  if (!originalLogin() || (generation && generation !== value)) {conflict()}
  generation ??= value
}

export function loginHeaders(headers = new Headers()): Headers {
  if (!token || !originalLogin()) {conflict()}
  headers.set(csrfHeader, token)
  if (generation) {headers.set(generationHeader, generation)}
  return headers
}

export async function authFetch(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error' })
  checkConflict(response)
  return response
}

/** The one write allowed after retirement. A reload must prove the original binding before a manual retry. */
export async function revokeLogin(signal: AbortSignal): Promise<boolean> {
  if (!generation || !originalLogin() || !lifetime.signal.aborted) {return false}
  const response = await authFetch(paths.revokeLogin, { method: 'POST', headers: loginHeaders(), signal })
  if (response.status !== 200) {return false}
  const result: unknown = await response.json()
  return !!result && typeof result === 'object' && 'revoked' in result && result.revoked === true
}

export function sameDocumentLogin(): boolean {
  if (lifetime.signal.aborted) {return false}
  const current = readCookie(csrfCookie)
  if (token === current) {return true}
  if (current) {lockForConflict()} else {window.dispatchEvent(new Event(loginChanged))}
  return false
}

export function lockWorkspace(): void {
  permission?.abort()
  permission = undefined
}

export function retireWorkspace(): void {
  if (lifetime.signal.aborted) {return}
  lifetime.abort()
  lockWorkspace()
  window.dispatchEvent(new Event(loginEnded))
}

export function unlockWorkspace(): void {
  if (!generation || !sameDocumentLogin()) {return}
  permission = new AbortController()
}

/** Capture once for a whole action, including uploads and retries. A later confirmation cannot resume that action. */
export function actionSignal(): AbortSignal {
  if (typeof window === 'undefined') {return lifetime.signal}
  return permission && sameDocumentLogin() ? permission.signal : AbortSignal.abort()
}

function requireLogin() {
  if (typeof window !== 'undefined' && (!sameDocumentLogin() || !generation)) {throw new DOMException('Login changed', 'AbortError')}
}

/** Only a same-login draft may finish saving while the page is leaving. */
export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const request = typeof input === 'object' && 'method' in input ? input : undefined
  const method = (init.method ?? request?.method ?? 'GET').toUpperCase()
  const headers = new Headers(init.headers ?? request?.headers)
  requireLogin()
  if (stateChanging.has(method)) {
    if (!(method === 'PUT' && typeof input === 'string' && input.endsWith('/draft'))) {actionSignal().throwIfAborted()}
    if (typeof window !== 'undefined') {loginHeaders(headers)}
  }
  const source = init.signal ?? request?.signal
  const signal = source && typeof AbortSignal.any === 'function' ? AbortSignal.any([source, lifetime.signal]) : source ?? lifetime.signal
  const response = await fetch(input, { ...init, headers, signal, credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error' })
  if (typeof window === 'undefined') {return response}
  checkConflict(response)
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
