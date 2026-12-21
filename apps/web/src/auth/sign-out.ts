import { useEffect, useState, useSyncExternalStore } from 'react'
import { actionSignal, loginCheckForEntry, originalLogin, retireWorkspace, revokeLogin } from '../api-fetch'

const key = 'bangent:sign-out'
export type SignOutState = 'pending' | 'uncertain' | 'changed'
let state: SignOutState | undefined
let marker: string | undefined

function update(next: SignOutState) {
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

export function restoreSignOut(): boolean {
  if (state) {return true}
  const saved = stored()
  if (!saved) {return false}
  retireWorkspace()
  marker = saved
  update('pending')
  void matches(saved).then(valid => update(valid && originalLogin() ? 'uncertain' : 'changed'), () => update('changed'))
  return true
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
  if (!originalLogin()) {return update('changed')}
  update('pending')
  const request = new AbortController()
  const deadline = setTimeout(() => request.abort(), 10_000)
  const channel = signOutChannel()
  const proof = marker
  try {
    channel?.postMessage(proof)
    const confirmed = await revokeLogin(request.signal)
    if (!originalLogin()) {return update('changed')}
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
  const [proof, setProof] = useState<string>()
  useEffect(() => {
    void check().then(setProof, () => setProof('unbound'))
  }, [])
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
