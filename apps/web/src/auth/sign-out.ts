import { useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { actionSignal, loginCheckForEntry, loginConflict, originalLogin, retireWorkspace, revokeLogin } from '../api-fetch'
import { identify, ViewerContext } from './auth-client'

const key = 'bangent:sign-out'
type LoginIssue = 'expired' | 'unverified'
export type SignOutState = 'pending' | 'uncertain' | 'changed' | LoginIssue
let state: SignOutState | undefined
let marker: string | undefined

function update(next: SignOutState) {
  if (state === 'changed') {return}
  state = next
  window.dispatchEvent(new Event(key))
}

function subscribe(notify: () => void) {
  window.addEventListener(key, notify)
  return () => window.removeEventListener(key, notify)
}

export function useSignOutState() {
  return useSyncExternalStore(subscribe, () => state, () => undefined)
}

function stored(): string | null {
  try {
    const value = sessionStorage.getItem(key)
    if (value) {return value}
  } catch { /* Check the entry-local fallback. */ }
  const entry: unknown = history.state
  return entry && typeof entry === 'object' && key in entry && typeof entry[key] === 'string' ? entry[key] : null
}

function remember(value: string) {
  marker = value
  try {sessionStorage.setItem(key, value)} catch {
    try {history.replaceState({ ...history.state, [key]: value }, '')} catch { /* Only this document can be retired. */ }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener(loginConflict, () => {
    remember('changed')
    update('changed')
  })
}

/** Leave a login fence, never a proof that could retry revocation. A confirmed conflict takes precedence. */
export function requireFreshLogin(issue: LoginIssue) {
  if (state) {return}
  retireWorkspace()
  remember('changed')
  update(issue)
}

/** Keep the fence through /login: a racing login can redirect the old tab to a private page instead. */
export function reachedLogin() {
  if (stored() === 'confirmed') {finishSignOut()}
}

/** An explicit sign-in after an uncertain exit must not follow its stale redirect target. */
export function finishSignOut(): boolean {
  const saved = stored()
  if (!saved) {return false}
  try {sessionStorage.removeItem(key)} catch { /* The fallback is scoped to the previous history entry. */ }
  return saved !== 'confirmed'
}

async function check(nonce: string = crypto.randomUUID()): Promise<string> {
  return `${nonce}:${await loginCheckForEntry(`sign-out:${nonce}`)}`
}

async function matches(value: string) {
  return value === await check(value.split(':')[0])
}

let needsCheck = false

async function restoreBinding(saved: string, signal: AbortSignal) {
  if (!originalLogin() || !saved.includes(':')) {return update('changed')}
  const viewer = await identify(signal)
  if (viewer.kind !== 'owner') {return update('uncertain')}
  if (!await matches(saved) || !originalLogin()) {return update('changed')}
  needsCheck = false
}

export function restoreSignOut(freshSessionLink: boolean): 'blocked' | 'guest-only' | undefined {
  if (state) {return 'blocked'}
  const saved = stored()
  if (!saved) {return}
  // The login document may have been left before its script ran. Keep the fence until identity is known.
  if (saved === 'confirmed' && freshSessionLink) {return 'guest-only'}
  retireWorkspace()
  marker = saved
  needsCheck = true
  update('pending')
  const request = new AbortController()
  const deadline = setTimeout(() => request.abort(), 10_000)
  void restoreBinding(saved, request.signal).catch(() => {}).finally(() => {
    clearTimeout(deadline)
    update('uncertain')
  })
  return 'blocked'
}

function signOutChannel() {
  try {return new BroadcastChannel(key)} catch {return undefined}
}

/** Revocation no longer removes the cookies. Retire other live copies of this login, never a replacement. */
export function watchSignOut(signal: AbortSignal) {
  const channel = signOutChannel()
  if (!channel) {return}
  signal.addEventListener('abort', () => channel.close(), { once: true })
  channel.onmessage = async ({ data }) => {
    if (typeof data !== 'string' || !await matches(data).catch(() => false) || signal.aborted || state) {return}
    remember(data)
    retireWorkspace()
    update(originalLogin() ? 'uncertain' : 'changed')
  }
}

async function attempt() {
  if (!originalLogin() || !marker) {return update('changed')}
  update('pending')
  const request = new AbortController()
  const deadline = setTimeout(() => request.abort(), 10_000)
  const channel = signOutChannel()
  const proof = marker
  try {
    if (needsCheck) {
      await restoreBinding(proof, request.signal)
      if (needsCheck) {return}
    }
    channel?.postMessage(proof)
    const confirmed = await revokeLogin(request.signal)
    if (!originalLogin() || state === 'changed') {return update('changed')}
    if (confirmed && !request.signal.aborted) {
      remember('confirmed')
      window.location.replace('/login')
      return
    }
  } catch {
    // A lost response says nothing about whether the server revoked this login.
  } finally {
    clearTimeout(deadline)
    channel?.postMessage(proof)
    channel?.close()
  }
  update('uncertain')
}

/** Prepare the check before enabling the button so even an immediate reload sees the fence. */
export function useSignOut() {
  const ready = useContext(ViewerContext)?.kind === 'owner'
  const [proof, setProof] = useState<string>()
  useEffect(() => {
    if (ready) {void check().then(setProof, () => setProof('unbound'))}
  }, [ready])
  if (!proof) {return undefined}
  return () => {
    if (state || actionSignal().aborted) {return}
    remember(proof)
    retireWorkspace()
    void attempt()
  }
}

export function retrySignOut() {
  if (state === 'uncertain') {void attempt()}
}
