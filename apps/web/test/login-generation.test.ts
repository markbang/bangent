import { expect, test } from 'bun:test'
import { csrfCookie, csrfHeader, paths } from '@bangent/protocol'
import type { actionSignal, apiFetch, bindLogin, currentLogin, lockWorkspace, loginChanged, loginConflict, retireWorkspace, revokeLogin, sameDocumentLogin, unlockWorkspace } from '../src/api-fetch'

type DocumentApi = {
  apiFetch: typeof apiFetch
  actionSignal: typeof actionSignal
  bindLogin: typeof bindLogin
  currentLogin: typeof currentLogin
  loginChanged: typeof loginChanged
  sameDocumentLogin: typeof sameDocumentLogin
  lockWorkspace: typeof lockWorkspace
  loginConflict: typeof loginConflict
  retireWorkspace: typeof retireWorkspace
  revokeLogin: typeof revokeLogin
  unlockWorkspace: typeof unlockWorkspace
}

const header = 'x-bangent-login-generation'
const original = 'a'.repeat(32)
const replacement = 'b'.repeat(32)

function isDocumentApi(value: unknown): value is DocumentApi {
  return !!value && typeof value === 'object' && 'apiFetch' in value && typeof value.apiFetch === 'function'
}

/** Use a fresh module instance for each document, not a reset hook in the page. */
async function inDocument(run: (page: DocumentApi) => Promise<void>) {
  const previous = ['window', 'document', 'fetch'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  try {
    Object.assign(globalThis, { window: new EventTarget(), document: { cookie: `${csrfCookie}=first` } })
    const path = `../src/api-fetch.ts?document=${crypto.randomUUID()}`
    const api: unknown = await import(path)
    if (!isDocumentApi(api)) {throw new Error('Document transport missing')}
    await run(api)
  } finally {
    for (const [key, value] of previous) {
      if (value) {Object.defineProperty(globalThis, key, value)} else {Reflect.deleteProperty(globalThis, key)}
    }
  }
}

test('only the bound document writes, including a leaving draft; ordinary 409 is not an auth event', () => inDocument(async page => {
  const calls: Array<Headers> = []
  globalThis.fetch = Object.assign((_url: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Headers(init?.headers))
    return Promise.resolve(Response.json({ error: { code: 'invalid-attachment' } }, { status: 409 }))
  }, { preconnect: fetch.preconnect })
  const draft = () => page.apiFetch('/api/sessions/example/draft', { method: 'PUT', keepalive: true })
  await expect(draft()).rejects.toThrow()
  expect(calls).toHaveLength(0)
  page.bindLogin(original)
  page.unlockWorkspace()
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    const response = await page.apiFetch('/api/sessions', { method, headers: { [header]: replacement } })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: { code: 'invalid-attachment' } })
  }
  page.lockWorkspace()
  await draft()
  expect(calls).toHaveLength(4)
  expect(calls.every(headers => headers.get(header) === original && headers.get(csrfHeader) === 'first')).toBe(true)
  expect(() => page.bindLogin(replacement)).toThrow()
  await expect(draft()).rejects.toThrow()
  expect(calls).toHaveLength(4)
}))

test('a dedicated 409 retires late responses and cannot replay even after another unlock', () => inDocument(async page => {
  page.bindLogin(original)
  page.unlockWorkspace()
  const action = page.actionSignal()
  let conflicts = 0
  let requests = 0
  window.addEventListener(page.loginConflict, () => conflicts++)
  const wait = Promise.withResolvers<Response>()
  globalThis.fetch = Object.assign(() => {
    if (++requests === 1) {return wait.promise}
    return Promise.resolve(Response.json({ error: { code: 'login-changed' } }, {
      status: 409, headers: { 'x-bangent-login-conflict': '1' },
    }))
  }, { preconnect: fetch.preconnect })
  const late = page.apiFetch('/api/sessions', { method: 'POST' })
  await expect(page.apiFetch(paths.logout, { method: 'POST' })).rejects.toThrow()
  expect(conflicts).toBe(1)
  expect(action.aborted).toBe(true)
  wait.resolve(Response.json({ ok: true }))
  await expect(late).rejects.toThrow()
  page.unlockWorkspace()
  await expect(page.apiFetch('/api/sessions')).rejects.toThrow()
  await expect(page.apiFetch('/api/sessions/example/draft', { method: 'PUT' })).rejects.toThrow()
  expect(requests).toBe(2)
}))

test('a late owner read and a queued draft cannot revive after cookie loss, even if the original cookie returns', () => inDocument(async page => {
  page.bindLogin(original)
  page.unlockWorkspace()
  const bound = page.currentLogin()
  const action = page.actionSignal()
  const response = Promise.withResolvers<Response>()
  let calls = 0
  globalThis.fetch = Object.assign(() => {calls++; return response.promise}, { preconnect: fetch.preconnect })
  window.addEventListener(page.loginChanged, page.retireWorkspace)
  const late = page.apiFetch('/api/sessions/example')
  document.cookie = ''
  expect(page.sameDocumentLogin()).toBe(false)
  expect(action.aborted).toBe(true)
  document.cookie = `${csrfCookie}=first`
  page.unlockWorkspace()
  expect(bound()).toBe(false)
  expect(page.actionSignal().aborted).toBe(true)
  response.resolve(Response.json({ ok: true }))
  await expect(late).rejects.toThrow()
  await expect(page.apiFetch('/api/sessions/example/draft', { method: 'PUT', keepalive: true })).rejects.toThrow()
  expect(calls).toBe(1)
}))

test('an uncertain revoke needs the original login and a positive acknowledgement', () => inDocument(async page => {
  page.bindLogin(original)
  page.retireWorkspace()
  let requests = 0
  globalThis.fetch = Object.assign((_url: RequestInfo | URL, init?: RequestInit) => {
    requests++
    expect(new Headers(init?.headers).get(header)).toBe(original)
    return Promise.resolve(Response.json({ error: { code: 'unauthorized' } }, { status: 401 }))
  }, { preconnect: fetch.preconnect })
  const signal = new AbortController().signal
  expect(await page.revokeLogin(signal)).toBe(false)
  document.cookie = `${csrfCookie}=second`
  expect(await page.revokeLogin(signal)).toBe(false)
  expect(requests).toBe(1)
}))
