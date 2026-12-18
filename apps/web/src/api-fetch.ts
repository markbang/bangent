import { csrfCookie, csrfHeader } from '@bangent/protocol'

export const loginEnded = 'bangent:login-ended'

const stateChanging = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const authPages = new Set(['/login', '/setup'])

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

/** A tab can miss the signed-out interval entirely. Check again before the first edit or send. */
export function watchLogin(change: () => void) {
  let login = readCookie(csrfCookie)
  const events = new AbortController()
  const options = { signal: events.signal, capture: true }
  const check = (event: Event) => {
    if ('key' in event && event.key !== 'Enter') {return}
    const next = readCookie(csrfCookie)
    if (next === login) {return}
    login = next
    if (event.type === 'beforeinput' || event.type === 'submit' || event.type === 'keydown') {
      event.preventDefault()
      event.stopPropagation()
    }
    window.dispatchEvent(new Event(loginEnded))
    change()
  }
  window.cookieStore?.addEventListener('change', check, options)
  document.addEventListener('visibilitychange', check, options)
  for (const name of ['pageshow', 'focus', 'beforeinput', 'submit', 'keydown']) {window.addEventListener(name, check, options)}
  return () => events.abort()
}

/** Leaves the app for the sign-in page, keeping the current page as `next`. */
export function goToLogin(): void {
  window.dispatchEvent(new Event(loginEnded))
  if (authPages.has(window.location.pathname)) {return}
  const next = `${window.location.pathname}${window.location.search}`
  window.location.assign(`/login?next=${encodeURIComponent(next)}`)
}

/**
 * `fetch` for `/api`: a state-changing request carries the session's CSRF token in `x-csrf-token`, and an answer of 401 means
 * the session is gone, so the page goes to sign-in.
 */
export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const request = typeof input === 'object' && 'method' in input ? input : undefined
  const method = (init.method ?? request?.method ?? 'GET').toUpperCase()
  const headers = new Headers(init.headers ?? request?.headers)
  if (stateChanging.has(method)) {
    const token = readCookie(csrfCookie)
    if (token !== undefined) {headers.set(csrfHeader, token)}
  }
  const response = await fetch(input, { ...init, headers, credentials: 'same-origin' })
  if (response.status === 401) {goToLogin()}
  return response
}
