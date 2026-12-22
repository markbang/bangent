import { csrfCookie, paths } from '@bangent/protocol'
import { createMemoryHistory } from '@tanstack/react-router'

const steps = Bun.argv.slice(2)
const calls: Array<string> = []
const navigation = new EventTarget()
const reload = new AbortController()
const page = Object.assign(new EventTarget(), {
  navigation: steps.includes('unsupported') ? undefined : navigation,
  location: { pathname: '/', replace: (path: string) => calls.push(path) },
  localStorage: { removeItem: () => calls.push('clear') },
})
const doc = Object.assign(new EventTarget(), { cookie: `${csrfCookie}=first`, body: { inert: false }, title: 'private' })
Object.assign(globalThis, {
  window: page, document: doc, navigator: { onLine: true }, history: { state: null }, sessionStorage: { getItem: () => null },
  fetch: (url: string) => {
    if (url !== paths.me) {throw new Error(`Unexpected request: ${url}`)}
    return Promise.resolve(Response.json({ user: { email: 'fixture@example.invalid' } }, {
      headers: { 'x-bangent-login-generation': 'a'.repeat(32) },
    }))
  },
})

const { protectWorkspace } = await import('../src/auth/workspace')
const { actionSignal, loginChanged, sameDocumentLogin } = await import('../src/api-fetch')
const ready = Promise.withResolvers<void>()
const dispose = protectWorkspace(createMemoryHistory({ initialEntries: ['/'] }), viewer => {
  if (viewer?.kind === 'owner') {ready.resolve()}
  else {calls.push('retire')}
}, 'Reconnecting')
await ready.promise
const action = actionSignal()
if (action.aborted || doc.body.inert) {throw new Error('Workspace not active')}
for (const step of steps) {
  calls.push(step)
  switch (step) {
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
