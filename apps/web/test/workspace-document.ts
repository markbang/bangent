import { csrfCookie, paths } from '@bangent/protocol'
import { createBrowserHistory, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { createFirstMemory } from '../src/chat/first-memory'

const steps = Bun.argv.slice(2)
const calls: Array<string> = []
const navigation = new EventTarget()
const reload = new AbortController()
let state: unknown
const page = Object.assign(new EventTarget(), {
  navigation: steps.includes('unsupported') ? undefined : navigation,
  location: Object.assign(new URL('https://fixture.invalid/'), { replace: (path: string) => calls.push(path) }),
  history: { get state() {return state}, replaceState: write, pushState: write },
  localStorage: { removeItem: () => calls.push('clear') },
})
function write(next: unknown, _: string, path?: string) {
  state = structuredClone(next)
  if (path) {page.location.href = new URL(path, page.location).href}
}
const doc = Object.assign(new EventTarget(), {
  cookie: `${csrfCookie}=first`, body: { inert: false, toggleAttribute: () => {} }, title: 'private', hidden: false, visibilityState: 'visible', hasFocus: () => false,
})
let checks = 0
const responses: Array<() => void> = []
const confirmed = Promise.withResolvers<void>()
Object.assign(globalThis, {
  window: page, document: doc, navigator: { onLine: true }, history: page.history, sessionStorage: { getItem: () => null },
  fetch: async (url: string, init: RequestInit) => {
    if (url !== paths.me) {throw new Error(`Unexpected request: ${url}`)}
    if (checks++ && steps.includes('pending')) {
      const canceled = () => calls.push('canceled')
      init.signal?.addEventListener('abort', canceled)
      await new Promise<void>(resolve => {responses.push(resolve)})
      init.signal?.removeEventListener('abort', canceled)
    }
    return Response.json({ user: { email: 'fixture@example.invalid' } }, {
      headers: { 'x-bangent-login-generation': 'a'.repeat(32) },
    })
  },
})

const { protectWorkspace, watchWorkspaceVisits } = await import('../src/auth/workspace')
const { actionSignal, loginChanged, sameDocumentLogin } = await import('../src/api-fetch')
const ready = Promise.withResolvers<void>()
const history = steps.includes('first') ? createBrowserHistory({ window: page }) : createMemoryHistory({ initialEntries: ['/'] })
const dispose = protectWorkspace(history, viewer => {
  if (viewer?.kind === 'owner') {
    if (checks > 1) {confirmed.resolve()}
    ready.resolve()
  } else {calls.push('retire')}
}, 'Reconnecting')
await ready.promise
const action = actionSignal()
if (action.aborted || doc.body.inert) {throw new Error('Workspace not active')}
for (const step of steps) {
  calls.push(step)
  switch (step) {
    case 'first': {
      const root = createRootRoute()
      const chat = createRoute({ getParentRoute: () => root, path: '/s/$sessionId' })
      const router = createRouter({ routeTree: root.addChildren([chat]), history })
      history.subscribe(() => void router.load())
      const memory = createFirstMemory()
      watchWorkspaceVisits(router, path => memory.navigate(path))
      const stream = memory.begin('app', () => true)({ id: 'new', project: 'app', title: '' })
      if (!stream) {throw new Error('Expected a new private chat')}
      const marked = Promise.withResolvers<void>()
      history.subscribe(({ location }) => {if ('privateVisit' in location.state) {marked.resolve()}})
      history.push('/s/new')
      await marked.promise
      calls.push('marked', stream.signal.aborted ? 'aborted' : 'live')
      history.push('/s/new')
      calls.push(stream.signal.aborted ? 'aborted' : 'live')
      break
    }
    case 'hidden':
    case 'visible':
      doc.hidden = step === 'hidden'
      doc.visibilityState = step
      doc.dispatchEvent(new Event('visibilitychange'))
      break
    case 'pending':
      if (!doc.body.inert || doc.title !== 'bangent' || !action.aborted || !actionSignal().aborted) {throw new Error('Workspace exposed')}
      calls.push(`${responses.length} checks`)
      break
    case 'release':
      for (const release of responses) {release()}
      await confirmed.promise
      if (doc.body.inert || actionSignal().aborted || !action.aborted) {throw new Error('Unexpected write permission')}
      break
    case 'unsupported': break
    case 'reload': {
      const event = Object.assign(new Event('navigate', { cancelable: true }), {
        navigationType: 'reload', destination: { sameDocument: false }, signal: reload.signal,
      })
      if (!navigation.dispatchEvent(event)) {throw new Error('User reload canceled')}
      break
    }
    case 'loss':
      doc.cookie = ''
      sameDocumentLogin()
      page.dispatchEvent(new Event(loginChanged))
      if (!action.aborted || !doc.body.inert || doc.title !== 'bangent') {throw new Error('Workspace not locked')}
      break
    case 'abort': reload.abort(); break
    case 'navigateerror': navigation.dispatchEvent(new Event(step)); break
    default: page.dispatchEvent(Object.assign(new Event(step), { persisted: true }))
  }
  await Promise.resolve()
}
dispose()
process.stdout.write(calls.join(' '))
