import { expect, test } from 'bun:test'
import { reloadEvidence, retired } from '../e2e/reading-entry-proof'
import type { EntryEvent, Loss } from '../e2e/reading-entry-proof'

const owner = { doc: 9, loader: 2 }
const session = { doc: 11, loader: 4 }
const login = { doc: 12, loader: 7 }
const home = { doc: 13, loader: 10 }

function scenario(path: 'login-first' | 'session', loss: Loss = 'clear', signIn = false) {
  const events: Array<EntryEvent> = []
  const emit = (kind: string, fields = {}) => events.push({ seq: events.length + 1, kind, ...fields })
  const open = (page: typeof owner) => {
    emit('context', page)
    emit(page === login || page === home ? 'unmarked' : 'marked', page)
    emit('unlocked', page)
    if (loss === 'clear') {emit('control-present', page)}
    emit('watching-storage', page)
  }
  const navigate = (from: typeof owner, to: typeof owner) => {
    const target = to === login ? 'login' : to === home ? 'home' : 'session'
    const network = { target, loader: to.loader, request: to === login ? 20 : to === home ? 21 : 19 }
    emit('request', { ...network, initiator: to === session ? 'other' : 'script' })
    emit('response', { ...network, status: 200 })
    emit('finished', { request: network.request })
    emit('context-end', from)
    emit('commit', { target, loader: to.loader })
    open(to)
    emit('load', { loader: to.loader })
    if (from === owner) {emit('reload-return', { path, ...to, request: network.request })}
  }
  emit('current', { target: 'session', loader: owner.loader })
  emit('load', { loader: owner.loader })
  open(owner)
  if (loss === 'clear') {
    emit('sample-start', owner)
    emit('sample', { ...owner, inert: false, hidden: false, noText: false, noChat: false })
  }
  emit(`${loss}-start`)
  emit(`${loss}-done`)
  emit('reload-call', { loader: owner.loader })
  emit('reload-ack')
  const reload = () => emit('start', { loader: session.loader, target: 'session', navigationType: 'reload', fresh: true })
  const source = path === 'login-first' ? owner : session
  if (source === session) {
    reload()
    if (loss === 'clear') {emit('reload', owner)}
  }
  if (loss === 'clear') {
    emit('bangent:login-changed', owner)
    emit('locked', owner)
    emit('removeItem', owner)
    emit('reading-cleared', owner)
    emit('bangent:login-ended', owner)
    emit('sample', { ...owner, inert: true, hidden: true, neutralTitle: true, noTitle: true, noText: true, noChat: true })
  }
  if (source === owner) {reload()}
  else {
    navigate(owner, session)
    emit('locked', session)
    if (loss === 'revoke') {
      emit('identity-request', { loader: session.loader, request: 31 })
      emit('identity', { loader: session.loader, request: 31, status: 401 })
    }
    emit('bangent:login-ended', session)
  }
  emit('replace-login', source)
  emit('locked', source)
  emit('renderer-intent', { loader: source.loader, target: 'login', reason: 'scriptInitiated', currentTab: true })
  emit('start', { loader: login.loader, target: 'login', navigationType: 'differentDocument', fresh: true })
  navigate(source, login)
  emit('login-ready', login)
  if (signIn) {
    emit('login-submit', login)
    emit('sign-in-request', { loader: login.loader, request: 32 })
    emit('sign-in', { loader: login.loader, request: 32, status: 200 })
    emit('identity-request', { loader: login.loader, request: 33 })
    emit('identity', { loader: login.loader, request: 33, status: 200 })
    emit('bangent:login-ended', login)
    emit('replace-home', login)
    emit('renderer-intent', { loader: login.loader, target: 'home', reason: 'scriptInitiated', currentTab: true })
    emit('start', { loader: home.loader, target: 'home', navigationType: 'differentDocument', fresh: true })
    navigate(login, home)
    emit('identity-request', { loader: home.loader, request: 34 })
    emit('identity', { loader: home.loader, request: 34, status: 200 })
    emit('home-ready', home)
  }
  return { events, dropped: 0 }
}

function sequence(events: Array<EntryEvent>, at = 0, remove = 0, ...insert: Array<EntryEvent>) {
  const copy = [...events]
  copy.splice(at, remove, ...insert)
  return { events: copy.map((event, index) => ({ ...event, seq: index + 1 })), dropped: 0 }
}

test('the browser may start reloading on either side of the trusted login replacement, but only while racing', () => {
  const { events } = scenario('login-first')
  const start = events.splice(events.findIndex(event => event.kind === 'start'), 1)[0]
  const call = events.findIndex(event => event.kind === 'reload-call')
  const exit = events.findIndex(event => event.kind === 'context-end')
  for (const index of events.keys()) {
    const log = sequence(events, index, 0, start)
    if (index > call && index <= exit) {
      expect(reloadEvidence(log, 'clear')?.path).toBe('login-first')
    } else {expect(() => reloadEvidence(log, 'clear')).toThrow()}
  }
})

test('a trusted replacement can start during cookie removal, before the immediate reload command', () => {
  const { events } = scenario('login-first')
  const index = events.findIndex(event => event.kind === 'clear-done')
  const command = events.splice(index, 3)
  const [start] = events.splice(events.findIndex(event => event.kind === 'start'), 1)
  const request = events.findIndex(event => event.kind === 'request')
  expect(reloadEvidence(sequence(events, request, 0, ...command, start), 'clear')?.path).toBe('login-first')
})

test('a live owner behind the login gate must unmount the chat and keep it unmounted', () => {
  const { events } = scenario('login-first')
  const sample = events.findIndex(event => event.kind === 'sample' && event.inert === true)
  const prefix = events.slice(0, sample).filter(event => !event.kind.startsWith('reload-'))
  const unmounted = events[sample]
  const masked = { ...unmounted, noChat: false }
  const gated = (...samples: Array<EntryEvent>) => retired(sequence([
    ...prefix, { seq: 0, kind: 'replace-login', ...owner }, { seq: 0, kind: 'gate-enter' }, { seq: 0, kind: 'sample-check' }, ...samples,
  ]))
  expect(gated(masked, masked)).toBe(false)
  expect(gated(masked, unmounted, unmounted)).toBe(true)
  expect(gated(unmounted, masked, unmounted)).toBe(false)
})

for (const path of ['session', 'login-first'] as const) {
  test(`${path}: the owner context can end before unmount, but masking and retirement must be observed`, () => {
    const { events } = scenario(path, 'clear', true)
    const lock = events.findIndex(event => event.kind === 'locked')
    const sample = events.findIndex(event => event.kind === 'sample' && event.inert === true)
    const exit = events.findIndex(event => event.kind === 'context-end')
    const returned = events.findIndex(event => event.kind === 'reload-return')
    const unmounted = events[sample]
    const masked = { ...unmounted, noChat: false }
    events[sample] = masked
    expect(reloadEvidence(sequence(events.slice(0, returned)), 'clear', 'load')?.path).toBe(path)
    expect(reloadEvidence(sequence(events, exit, 0, masked, masked), 'clear', 'home')?.path).toBe(path)
    expect(reloadEvidence(sequence(events, exit, 0, unmounted, unmounted), 'clear', 'home')?.path).toBe(path)

    const reject = (at: number, remove: number, ...insert: Array<EntryEvent>) => {
      expect(() => reloadEvidence(sequence(events, at, remove, ...insert), 'clear', 'home')).toThrow()
    }
    reject(events.findIndex(event => event.kind === 'sample'), 1)
    reject(sample, 1)
    const early = sequence(events, sample, 1)
    expect(() => reloadEvidence(sequence(early.events, lock + 1, 0, masked), 'clear', 'home')).toThrow()
    reject(exit, 1)
    reject(exit, 1, { ...events[exit], ...login })
    reject(exit + 1, 0, masked)
    reject(lock + 1, 0, unmounted)
    reject(exit, 0, unmounted, masked, unmounted)
    for (const field of ['inert', 'hidden', 'neutralTitle', 'noTitle', 'noText']) {
      const exposed = { ...masked, [field]: false }
      reject(lock + 1, 0, exposed)
      reject(exit, 0, exposed, masked)
    }
  })

  test(`${path}: account for the losing request only in a complete competing navigation`, () => {
    const { events } = scenario(path, 'clear', true)
    const reload = events.splice(events.findIndex(event => event.kind === 'start'), 1)[0]
    const firstRequest = events.findIndex(event => event.kind === 'request')
    const cancelled = { kind: 'document-failed', seq: 0, request: 18, canceled: true, blocked: false, aborted: true, error: 'net::ERR_ABORTED' }
    const losing = path === 'session' ? [
      { kind: 'replace-login', seq: 0, ...owner },
      { kind: 'renderer-intent', seq: 0, loader: owner.loader, target: 'login', reason: 'scriptInitiated', currentTab: true },
      { kind: 'start', seq: 0, loader: 6, target: 'login', navigationType: 'differentDocument', fresh: true },
      { kind: 'request', seq: 0, loader: 6, target: 'login', request: 18, initiator: 'script' },
      cancelled, reload,
    ] : [reload, { kind: 'request', seq: 0, loader: reload.loader, target: 'session', request: 18, initiator: 'other' }, cancelled]
    const log = sequence(events, firstRequest, 0, ...losing)
    expect(reloadEvidence(log, 'clear', 'home')?.path).toBe(path)
    const index = log.events.findIndex(event => event.kind === 'document-failed')
    const reject = (at: number, remove: number, ...insert: Array<EntryEvent>) => {
      expect(() => reloadEvidence(sequence(log.events, at, remove, ...insert), 'clear', 'home')).toThrow()
    }
    for (const [key, value] of [['request', 20], ['request', 35], ['aborted', false], ['canceled', false], ['blocked', true], ['error', 'net::ERR_FAILED']] as const) {
      reject(index, 1, { ...cancelled, [key]: value })
    }
    reject(index, 0, cancelled)
    reject(index, 0, { seq: 0, kind: 'finished', request: 18 })
    reject(index, 0, { seq: 0, kind: 'failed', request: 18 })
    reject(index - 1, 1, { ...log.events[index - 1], loader: 999 })
    for (const [i, event] of log.events.entries()) {
      if (!['locked', 'unlocked', 'reload'].includes(event.kind)) {reject(i, 1)}
      if (event.kind === 'sign-in' || event.kind === 'identity') {reject(i, 1, { ...event, status: 401 })}
    }
  })

  test(`${path}: final success cannot hide an omitted clear, a transient leak, a late callback or a missing observation`, () => {
    const log = scenario(path, 'clear', true)
    const { events } = log
    expect(reloadEvidence(log, 'clear', 'home')?.path).toBe(path)
    expect(() => reloadEvidence({ events, dropped: 1 }, 'clear', 'home')).toThrow()
    const reject = (at: number, remove: number, ...insert: Array<EntryEvent>) => {
      expect(() => reloadEvidence(sequence(events, at, remove, ...insert), 'clear', 'home')).toThrow()
    }
    reject(events.findIndex(event => event.kind === 'removeItem'), 2)
    const sample = events.findIndex(event => event.kind === 'sample' && event.inert === true)
    for (const field of ['inert', 'hidden', 'neutralTitle', 'noText', 'noTitle', 'noChat']) {
      reject(sample + 1, 0, { ...events[sample], [field]: false })
    }
    const post = events.findIndex(event => event.kind === 'sign-in-request')
    const homeReady = events.findIndex(event => event.kind === 'home-ready')
    for (const kind of ['getItem', 'setItem', 'clear', 'control-access', 'private-content', 'guest-read', 'thread-read', 'api-write', 'exception', 'unavailable']) {
      reject(sample + 1, 0, { ...owner, seq: 0, kind })
      reject(post, 0, { ...login, seq: 0, kind })
      reject(homeReady, 0, { ...home, seq: 0, kind })
    }
    reject(sample + 1, 0, { ...owner, seq: 0, kind: 'unlocked' }, { ...owner, seq: 0, kind: 'locked' })
    reject(post, 0, { ...owner, seq: 0, kind: 'locked' })
    reject(post, 1, { ...events[post], loader: owner.loader })
    expect(() => reloadEvidence(scenario(path), 'clear', 'home')).toThrow()
  })
}

test('a complete login load is not proof of login readiness', () => {
  const { events } = scenario('login-first')
  const prefix = sequence(events.slice(0, -2))
  expect(reloadEvidence(prefix, 'clear', 'load')?.path).toBe('login-first')
  expect(() => reloadEvidence(prefix, 'clear')).toThrow()
  for (const kind of ['failed', 'reload-error', 'proof-error', 'guest-read', 'api-write', 'private-content', 'setItem', 'clear']) {
    expect(() => reloadEvidence(sequence([...events, { kind, seq: 0 }]), 'clear')).toThrow()
  }
})

for (const [path, loss] of [['login-first', 'clear'], ['session', 'clear'], ['session', 'revoke']] as const) {
  test(`${loss} → ${path} needs complete, live, matching evidence`, () => {
    const log = scenario(path, loss)
    expect(reloadEvidence(log, loss)?.path).toBe(path)
    const { events } = log
    const reject = (at: number, remove: number, ...insert: Array<EntryEvent>) => {
      expect(() => reloadEvidence(sequence(events, at, remove, ...insert), loss)).toThrow()
    }
    for (const [index, event] of events.entries()) {
      if (!['locked', 'unlocked'].includes(event.kind)) {reject(index, 1)}
      if ('loader' in event && event.kind !== 'start') {reject(index, 1, { ...event, loader: 101 })}
      if (event.kind === 'bangent:login-ended' || event.kind === 'replace-login') {reject(index, 1, { ...event, ...login })}
      if (event.kind === 'start') {reject(index, 1, { ...event, fresh: false })}
      if (event.kind === 'renderer-intent') {
        reject(index, 1, { ...event, currentTab: false })
        reject(index, 1, { ...event, reason: 'anchorClick' })
        reject(index, 0, event)
        reject(index, 0, { kind: 'pagehide', seq: 0, ...(path === 'session' ? session : owner) })
      }
    }
    const source = path === 'session' ? session : owner
    const lock = events.findIndex(event => event.kind === 'locked')
    reject(lock, 1)
    reject(lock + 1, 0, { ...source, kind: 'unlocked', seq: 0 })
    reject(lock + 1, 0, { ...source, kind: 'locked', doc: login.doc, seq: 0 })
    reject(lock + 1, 0, { kind: 'request', loader: session.loader, target: 'session', seq: 0 })
  })
}

test('a cookie-less session can retire before load but must load before its context ends', () => {
  const { events } = scenario('session')
  const index = events.findIndex(event => event.kind === 'load' && event.loader === session.loader)
  const [load, returned] = events.splice(index, 2)
  const ended = events.findIndex(event => event.kind === 'bangent:login-ended' && event.doc === session.doc)
  const exit = events.findIndex(event => event.kind === 'context-end' && event.doc === session.doc)
  expect(() => reloadEvidence(sequence(events, ended + 1, 0, returned), 'clear')).toThrow()
  expect(() => reloadEvidence(sequence(events, exit + 1, 0, load, returned), 'clear')).toThrow()
  expect(reloadEvidence(sequence(events, ended + 1, 0, load, returned), 'clear')?.path).toBe('session')
})

test('a revoked session cannot retire before its identity response', () => {
  const { events } = scenario('session', 'revoke')
  const [ended] = events.splice(events.findIndex(event => event.kind === 'bangent:login-ended'), 1)
  const answer = events.findIndex(event => event.kind === 'identity')
  expect(() => reloadEvidence(sequence(events, answer, 0, ended), 'revoke')).toThrow()
})

test('revocation requires the matching session identity exchange, not just a 401 somewhere', () => {
  expect(() => reloadEvidence(scenario('login-first', 'revoke'), 'revoke')).toThrow()
  for (const [key, value] of [['request', 32], ['status', 200], ['loader', login.loader]] as const) {
    const { events } = scenario('session', 'revoke')
    const log = sequence(events.map(event => event.kind === 'identity' ? { ...event, [key]: value } : event))
    expect(() => reloadEvidence(log, 'revoke')).toThrow()
  }
})
