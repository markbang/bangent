import { expect, test } from 'bun:test'
import type { EntryInputs } from '../e2e/reading-entry-probe'
import { watchReadingEntry } from '../e2e/reading-entry-probe'
import { reloadEvidence } from '../e2e/reading-entry-proof'

const session = 'https://reading.invalid/s/test'
const login = 'https://reading.invalid/login'
const frameId = 'main'

// Supply only the CDP inputs. Document IDs, candidates and the reload result all come from the probe.
function channel() {
  type Listeners = { [K in keyof EntryInputs]: (event: EntryInputs[K]) => void }
  const listeners: Partial<Listeners> = {}
  const emit = <K extends keyof EntryInputs>(name: K, event: EntryInputs[K]) => {
    const listener = listeners[name]
    if (!listener) {throw new Error(`Missing listener for ${name}`)}
    listener(event)
  }
  let frame = { id: frameId, url: session, loaderId: 'original' }
  function send(name: 'Page.getFrameTree'): Promise<{ frameTree: { frame: typeof frame } }>
  function send(name: string): Promise<Record<string, never>>
  function send(name: string) {
    if (name === 'Page.getFrameTree') {return Promise.resolve({ frameTree: { frame } })}
    return Promise.resolve({})
  }
  const cdp = {
    on<K extends keyof EntryInputs>(name: K, listener: Listeners[K]) {listeners[name] = listener},
    send,
  }
  const page = {
    context: () => ({ newCDPSession: () => Promise.resolve(cdp) }),
    addInitScript: () => Promise.resolve(),
    evaluate: () => Promise.resolve(undefined),
  }
  const commit = (url = session, loaderId = 'reload') => {
    frame = { id: frameId, url, loaderId }
    emit('Page.frameNavigated', { frame })
  }
  const open = (id: number) => emit('Runtime.executionContextCreated', {
    context: { id, uniqueId: `doc-${id}`, auxData: { frameId, isDefault: true } },
  })
  const end = () => emit('Runtime.executionContextDestroyed', { executionContextId: 1 })
  const signal = (payload: string, executionContextId = 1) => emit('Runtime.bindingCalled', {
    name: 'readingEntryEvent', payload, executionContextId,
  })
  const load = () => emit('Page.lifecycleEvent', { frameId, name: 'load', loaderId: frame.loaderId })
  const replace = () => signal('replace-login')
  const start = (url = session, loaderId = 'reload', navigationType = 'reload') =>
    emit('Page.frameStartedNavigating', { frameId, url, loaderId, navigationType })
  const request = (url = login, disposition = 'currentTab', reason = 'scriptInitiated') =>
    emit('Page.frameRequestedNavigation', { frameId, url, disposition, reason })
  return { page, emit, commit, open, end, signal, load, replace, start, request }
}

type Sequence = (input: ReturnType<typeof channel>) => void

async function observe(sequence: Sequence, outcome: 'unknown' | 'ready' = 'unknown', beforeCall?: Sequence) {
  const input = channel()
  const { page, emit, commit, open, end, signal, load, start } = input
  const probe = await watchReadingEntry(page)
  load()
  open(1)
  signal(`visit:${'a'.repeat(64)}`)
  signal('unlocked')
  signal('control-present')
  signal('watching-storage')
  signal('sample-start')
  signal('sample:000000')
  probe.record('clear-start')
  probe.record('clear-done')
  beforeCall?.(input)
  const reload = probe.reload('clear')
  signal('bangent:login-changed')
  signal('locked')
  signal('removeItem')
  signal('reading-cleared')
  signal('bangent:login-ended')
  signal('sample:111111')
  sequence(input)
  start(login, 'login', 'differentDocument')
  const network = { frameId, requestId: 'request', loaderId: 'login', type: 'Document' }
  emit('Network.requestWillBeSent', { ...network, request: { url: login, method: 'GET' }, initiator: { type: 'script' } })
  emit('Network.responseReceived', { ...network, response: { url: login, status: 200 } })
  end()
  commit(login, 'login')
  open(2)
  signal('unmarked', 2)
  signal('control-present', 2)
  signal('watching-storage', 2)
  emit('Network.loadingFinished', network)
  load()
  if (outcome === 'ready') {
    await reload
    signal('login-ready', 2)
  } else {
    await expect(reload).rejects.toThrow('reading entry:')
  }
  const log = await probe.report()
  expect(log.dropped).toBe(0)
  if (outcome === 'ready') {expect(reloadEvidence(log, 'clear')?.path).toBe('login-first')}
  else {expect(log.events.at(-1)?.kind).toBe('proof-error')}
  const owner = log.events.find(event => event.kind === 'marked')?.doc
  expect(owner).toBeNumber()
  const starts = log.events.filter(event => event.kind === 'start')
  expect(starts.at(-1)?.target).toBe('login')
  for (const event of starts.slice(0, -1)) {expect(event.candidate).toBe('unknown')}
  expect(starts.at(-1)?.candidate).toBe(outcome === 'unknown' ? 'unknown' : owner)
}

test('the owner can retire and initiate replacement before the browser reports starting the reload', async () => {
  await observe(({ replace, start, request }) => {replace(); start(); request()}, 'ready')
  await observe(({ replace, start, request }) => {replace(); request(); start()}, 'ready')
})

test('reload start before replace still proves a complete login-first navigation', async () => {
  await observe(({ replace, start, request }) => {start(); replace(); request()}, 'ready')
})

test('only this session reload start can intervene, never a commit or another start', async () => {
  await observe(({ start, request }) => {start(); request()}, 'unknown', ({ replace }) => replace())
  await observe(({ start, request }) => {start(); request()}, 'unknown', ({ replace, start, request }) => {
    replace(); start(session, 'unrelated'); request(); start(login, 'unrelated-login', 'differentDocument')
  })
  await observe(({ replace, start, commit, request }) => {replace(); start(); commit(); request()})
  await observe(({ replace, start, request }) => {replace(); start(); start(session, 'again'); request()})
  await observe(({ replace, start, request }) => {replace(); start(session, 'original'); request()})
  await observe(({ replace, start, request }) => {replace(); start(session, 'other', 'differentDocument'); request()})
  await observe(({ replace, start, request }) => {replace(); start(`${session}-other`); request()})
})

test('duplicate replaces stay ambiguous on either side of the reload start', async () => {
  await observe(({ replace, start, request }) => {replace(); replace(); start(); request()})
  await observe(({ replace, start, request }) => {replace(); start(); replace(); request()})
  await observe(({ replace, start, request }) => {replace(); request(); start(); replace(); request()})
})

test('only a fresh same-tab script request for login matches', async () => {
  await observe(({ replace, start, request }) => {replace(); start(); request(login, 'newTab')})
  await observe(({ replace, start, request }) => {replace(); start(); request(login, 'currentTab', 'anchorClick')})
  await observe(({ replace, start, request }) => {replace(); start(); request(session)})
  await observe(({ replace, start, request }) => {request(); start(); replace()})
  await observe(({ replace, start, request }) => {replace(); request(); start(); request()})
  await observe(({ replace, start, request }) => {replace(); start(); request(); request()})
  await observe(({ replace, start, request, signal }) => {replace(); start(); signal('failed'); request()})
})

test('an ended context or a late old document cannot supply the candidate', async () => {
  await observe(({ replace, start, end, request }) => {replace(); start(); end(); request()})
  await observe(({ replace, start, emit, request }) => {replace(); start(); emit('Runtime.executionContextsCleared', undefined); request()})
  await observe(({ replace, start, signal, request }) => {replace(); start(); signal('pagehide'); request()})
  await observe(({ replace, start, end, request }) => {start(); end(); replace(); request()})
  await observe(({ replace, start, commit, request }) => {start(); commit(); replace(); request()})
})
