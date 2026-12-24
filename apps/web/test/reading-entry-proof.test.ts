import { expect, test } from 'bun:test'
import { reloadEvidence } from '../e2e/reading-entry-proof'
import type { EntryEvent, Loss } from '../e2e/reading-entry-proof'

const owner = { doc: 9, loader: 2 }
const session = { doc: 11, loader: 4 }
const login = { doc: 12, loader: 7 }

function scenario(path: 'login-first' | 'session', loss: Loss = 'clear') {
  const events: Array<EntryEvent> = []
  const emit = (kind: string, fields = {}) => events.push({ seq: events.length + 1, kind, ...fields })
  const open = (page: typeof owner) => {
    emit('context', page)
    emit(page === login ? 'unmarked' : 'marked', page)
    emit('unlocked', page)
    emit('watching-storage', page)
  }
  const navigate = (from: typeof owner, to: typeof owner) => {
    const target = to === login ? 'login' : 'session'
    const network = { target, loader: to.loader, request: to === login ? 20 : 19 }
    emit('request', { ...network, initiator: to === login ? 'script' : 'other' })
    emit('response', { ...network, status: 200 })
    emit('context-end', from)
    emit('commit', { target, loader: to.loader })
    open(to)
    emit('load', { loader: to.loader })
    if (from === owner) {emit('reload-return', { path, ...to, request: network.request })}
  }
  emit('current', { target: 'session', loader: owner.loader })
  emit('load', { loader: owner.loader })
  open(owner)
  emit(`${loss}-start`)
  emit(`${loss}-done`)
  emit('reload-call')
  const reload = () => emit('start', { loader: session.loader, target: 'session', navigationType: 'reload', candidate: 'unknown' })
  const source = path === 'login-first' ? owner : session
  if (source === owner) {
    emit('locked', owner)
    emit('removeItem', owner)
    emit('reading-cleared', owner)
    emit('bangent:login-ended', owner)
    reload()
  } else {
    reload()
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
  emit('start', { loader: login.loader, target: 'login', navigationType: 'differentDocument', candidate: source.doc })
  navigate(source, login)
  emit('login-ready', login)
  return { events, dropped: 0 }
}

function sequence(events: Array<EntryEvent>, at = 0, remove = 0, ...insert: Array<EntryEvent>) {
  const copy = [...events]
  copy.splice(at, remove, ...insert)
  return { events: copy.map((event, index) => ({ ...event, seq: index + 1 })), dropped: 0 }
}

test('cookie loss and browser reload start can interleave, but both precede the same trusted replace', () => {
  const { events } = scenario('login-first')
  const start = events.splice(events.findIndex(event => event.kind === 'start'), 1)[0]
  for (const [index, event] of events.entries()) {
    const log = sequence(events, index, 0, start)
    if (['locked', 'removeItem', 'reading-cleared', 'bangent:login-ended', 'replace-login'].includes(event.kind)
      && index <= events.findIndex(item => item.kind === 'replace-login')) {
      expect(reloadEvidence(log, 'clear')?.path).toBe('login-first')
    } else {expect(() => reloadEvidence(log, 'clear')).toThrow()}
  }
})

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
      if (event.kind === 'renderer-intent') {reject(index, 1, { ...event, currentTab: false })}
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
  const ended = events.findIndex(event => event.kind === 'bangent:login-ended')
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
