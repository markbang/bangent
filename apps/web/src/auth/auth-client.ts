import { ApiError, createClient, csrfHeader } from '@bangent/sdk'
import { createContext } from 'react'
import { authFetch, bindLogin, conflict, csrfValue, fingerprint, hasLogin, loginCheckForEntry, loginHeaders, originalLogin, readingScope, responseGeneration, retireWorkspace, sameDocumentLogin } from '../api-fetch'
import { clearReadingPositions } from '../chat/reading-position'

const { auth } = createClient({ fetch: authFetch })

export const setupState = (signal?: AbortSignal) => auth.state({ signal })
export const setupRequired = async () => (await setupState()).setupRequired

export type Viewer = { kind: 'owner'; readingScope: string | undefined } | { kind: 'guest' }
export const ViewerContext = createContext<Viewer | undefined>(undefined)

async function identity(headers: Headers, signal: AbortSignal) {
  let value: string | undefined
  const client = createClient({ fetch: async (url, init) => {
    const response = await authFetch(url, { ...init, headers })
    signal.throwIfAborted()
    if (response.ok) {value = responseGeneration(response)}
    return response
  } })
  const { user } = await client.auth.me({ signal })
  signal.throwIfAborted()
  if (!user?.email || typeof user.email !== 'string' || !value) {throw new Error('Invalid login response')}
  return value
}

/** A failed check is not a guest login, nor permission to keep using an earlier answer. */
export async function identify(signal: AbortSignal): Promise<Viewer> {
  try {
    const value = await identity(loginHeaders(), signal)
    const scope = await readingScope().catch(() => undefined)
    signal.throwIfAborted()
    bindLogin(value)
    return { kind: 'owner', readingScope: scope }
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {return { kind: 'guest' }}
    throw error
  }
}

const handoff = 'bangent:login-handoff'

/** Only the document signed in by this form can follow a guest's explicit deep link. */
export async function checkHandoff() {
  let proof: string | null
  try {proof = sessionStorage.getItem(handoff)} catch {return}
  if (!proof) {return}
  if (proof !== await loginCheckForEntry(proof.split(':')[0]).then(hash => `${proof.split(':')[0]}:${hash}`)) {conflict()}
  if (sessionStorage.getItem(handoff) === proof) {sessionStorage.removeItem(handoff)}
}

let replacing = false
export async function prepareLogin(signal: AbortSignal) {
  if (!hasLogin) {return}
  try {
    const value = await identity(loginHeaders(), signal)
    if (!reauth()) {conflict()}
    bindLogin(value)
    replacing = true
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) {throw error}
  }
}

const reauth = () => new URLSearchParams(window.location.search).get('reauth') === '1'

/** Never queue credentials behind another tab's sign-in or adopt its response as this form's destination. */
async function submit(kind: 'setup' | 'login', email: string, password: string, signal: AbortSignal, setupToken?: string) {
  const send = async () => {
    signal.throwIfAborted()
    if (!sameDocumentLogin()) {conflict()}
    let issued: string | undefined
    const client = createClient({ fetch: async (url, init) => {
      const headers = new Headers(init.headers)
      if (replacing) {loginHeaders(headers)}
      const response = await authFetch(url, { ...init, headers, signal })
      signal.throwIfAborted()
      if (response.ok) {issued = responseGeneration(response)}
      else if (!sameDocumentLogin() || (replacing && response.status === 403)) {conflict()}
      return response
    } })
    try {
      if (kind === 'setup') {await client.auth.setup({ email, password, setupToken })}
      else {await client.auth.login({ email, password })}
    } catch (error) {
      if (kind === 'setup') {throw error}
      signal.throwIfAborted()
      if (error instanceof ApiError) {
        if (replacing && error.status === 401 && error.code === 'unauthorized') {return { issue: 'expired' as const }}
        if (error.status < 500) {throw error}
      }
      return { issue: 'unverified' as const }
    }
    const csrf = csrfValue()
    if (!csrf || originalLogin() || !issued) {conflict()}
    const current = await identity(new Headers({ [csrfHeader]: csrf }), signal).catch(() => {
      if (kind === 'setup') {conflict()}
      return undefined
    })
    signal.throwIfAborted()
    if (!current) {return { issue: 'unverified' as const }}
    if (current !== issued || csrf !== csrfValue()) {conflict()}
    const nonce = crypto.randomUUID()
    const hash = await fingerprint(`bangent:history:${nonce}:${csrf}:${issued}`)
    if (hasLogin) {clearReadingPositions(await readingScope())}
    signal.throwIfAborted()
    if (csrf !== csrfValue()) {conflict()}
    retireWorkspace()
    try {
      if (kind === 'login' && !replacing && !reauth()) {
        sessionStorage.setItem(handoff, `${nonce}:${hash}`)
        return nextPath(window.location.search)
      }
      sessionStorage.removeItem(handoff)
    } catch { /* Without a handoff check, land at the neutral root. */ }
    return '/'
  }
  if (!navigator.locks) {return send()}
  return navigator.locks.request('bangent:login', { ifAvailable: true }, lock => lock ? send() : conflict())
}

export const login = (email: string, password: string, signal: AbortSignal) => submit('login', email, password, signal)
export const setup = (email: string, password: string, signal: AbortSignal, setupToken?: string) => submit('setup', email, password, signal, setupToken)

/** `next` from the URL when it is a path on this origin; else the app. */
export function nextPath(search: string): string {
  const next = new URLSearchParams(search).get('next')
  if (next === null || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\') || Array.from(next).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {return '/'}
  const path = next.split(/[?#]/)[0]
  return path === '/login' || path === '/setup' ? '/' : next
}
