type Field = string | number | boolean
export type EntryEvent = { seq: number; kind: string; [field: string]: Field }
export type EntryLog = { events: Array<EntryEvent>; dropped: number }

function requireEvidence(condition: boolean, message: string): asserts condition {
  if (!condition) {throw new Error(`reading entry: ${message}`)}
}

export type Loss = 'clear' | 'revoke'

function original({ events, dropped }: EntryLog, loss: Loss = 'clear') {
  requireEvidence(dropped === 0 && events.every((event, index) => event.seq === index + 1), 'incomplete event stream')
  requireEvidence(!events.some(event => ['detach', 'unavailable', 'redirect', 'sample-error'].includes(event.kind)), 'lost observation')
  const current = events[0]
  const marked = events.find(event => event.kind === 'marked')
  const boundary = events.filter(event => ['clear-start', 'clear-done', 'revoke-start', 'revoke-done'].includes(event.kind))
  const [clear, cleared] = boundary
  requireEvidence(boundary.length === 2 && clear.kind === `${loss}-start` && cleared.kind === `${loss}-done`, 'missing login loss boundary')
  requireEvidence(current?.kind === 'current' && current.target === 'session' && !!marked && marked.loader === current.loader
    && marked.seq < clear.seq && events.some(event => event.kind === 'context' && event.doc === marked.doc
      && event.loader === current.loader && event.seq < marked.seq), 'missing marked owner document')
  return { owner: marked, clear, cleared }
}

export function retired(log: EntryLog) {
  const { owner, clear, cleared } = original(log)
  const { events } = log
  requireEvidence(!events.some(event => ['commit', 'pagehide', 'context-end', 'failed', 'gate-release'].includes(event.kind)), 'owner left before release')
  const sameDocument = (event: EntryEvent) => event.doc === owner.doc && event.loader === owner.loader
  requireEvidence(!events.some(event => 'doc' in event && !sameDocument(event)), 'unexpected document before release')
  const armed = events.find(event => event.kind === 'sample-start')
  const gate = events.filter(event => event.kind === 'gate-enter')
  const check = events.find(event => event.kind === 'sample-check')
  if (!armed || !sameDocument(armed) || armed.seq >= clear.seq || gate.length !== 1 || gate[0].seq <= clear.seq
    || !check || check.seq <= cleared.seq) {return false}

  // Tab and the gate bound acceptance, not sampling: a retiring document may never paint again.
  const loss = events.filter(event => event.seq > clear.seq && sameDocument(event))
  const locked = loss.find(event => event.kind === 'locked')
  const ended = loss.find(event => event.kind === 'bangent:login-ended')
  if (!locked || !ended || loss.some(event => event.kind === 'unlocked' && event.seq > locked.seq)) {return false}
  const after = Math.max(cleared.seq, locked.seq, ended.seq)
  const samples = events.filter(event => event.kind === 'sample' && event.seq > after)
  const complete = (sample: EntryEvent) => sameDocument(sample) && sample.inert === true && sample.hidden === true
    && sample.neutralTitle === true && sample.noTitle === true && sample.noText === true && sample.noChat === true
  const first = samples.findIndex(complete)
  return first !== -1 && samples.slice(first).every(complete)
}

const validId = (id: Field) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0
const belongs = (event: EntryEvent, context: EntryEvent) => event.doc === context.doc && event.loader === context.loader
const ordered = (...chain: Array<EntryEvent>) => chain.every((event, i) => event && (!i || chain[i - 1].seq < event.seq))

// The first load releases the control's identity check. Only the final, whole-stream check can pass the test.
export function reloadEvidence(log: EntryLog, loss: Loss, checkpoint: 'load' | 'ready' = 'ready') {
  const { owner, clear, cleared } = original(log, loss)
  const { events } = log
  const all = (kind: string) => events.filter(event => event.kind === kind)
  const one = (kind: string) => {
    const matches = all(kind)
    requireEvidence(matches.length === 1, `expected one ${kind}`)
    return matches[0]
  }
  requireEvidence(!events.some(event => ['failed', 'reload-error', 'other-intent', 'guest-read', 'api-write', 'setItem', 'clear',
    'private-content', 'bangent:login-conflict'].includes(event.kind)), 'navigation, privacy or login failure')
  const call = one('reload-call')
  const [reload, login] = all('start')
  requireEvidence(cleared.seq < call.seq && all('start').length <= 2, 'ambiguous reload command')
  const requests = all('request')
  const responses = all('response')
  const commits = all('commit')
  const loads = all('load').filter(event => event.loader !== owner.loader || event.seq > clear.seq)
  if (checkpoint === 'load' && !loads.length) {return}
  requireEvidence(ordered(call, reload) && reload.target === 'session' && reload.navigationType === 'reload'
    && validId(reload.loader) && reload.loader !== owner.loader && reload.candidate === 'unknown', 'missing browser reload')

  const contexts = all('context')
  const ends = all('context-end')
  const marks = events.filter(event => event.kind === 'marked' || event.kind === 'unmarked')
  const watching = all('watching-storage')
  requireEvidence(validId(owner.doc) && validId(owner.loader) && marks[0] === owner && belongs(owner, contexts[0])
    && ordered(one('current'), contexts[0], owner, watching[0], clear) && belongs(watching[0], owner)
    && all('unlocked').some(event => belongs(event, owner) && ordered(owner, event, watching[0])), 'unobserved owner')
  const document = (index: number, start: EntryEvent, target: 'login' | 'session') => {
    const request = requests[index], response = responses[index], commit = commits[index], load = loads[index]
    const context = contexts[index + 1], mark = marks[index + 1], watch = watching[index + 1]
    requireEvidence(ordered(start, request, response, commit, context, mark, watch, load)
      && [start, request, response, commit].every(event => event.target === target)
      && [request, response, commit, context, load].every(event => event.loader === start.loader)
      && validId(request.request) && request.request === response.request && response.status === 200
      && request.initiator === (target === 'login' ? 'script' : 'other'), `incomplete ${target} navigation`)
    requireEvidence(ordered(response, ends[index], commit) && belongs(ends[index], contexts[index])
      && validId(context.doc) && belongs(mark, context) && belongs(watch, context)
      && mark.kind === (target === 'login' ? 'unmarked' : 'marked'), `wrong ${target} document`)
    return { loader: start.loader, request: request.request, doc: context.doc }
  }
  const loginFirst = requests[0]?.target === 'login'
  requireEvidence(!loginFirst || loss === 'clear', 'control requires the original session reload')
  const first = loginFirst ? document(0, login, 'login') : document(0, reload, 'session')
  const proof = { ...first, path: loginFirst ? 'login-first' : 'session' }
  if (!loginFirst && checkpoint === 'load') {return proof}

  const count = loginFirst ? 1 : 2
  requireEvidence([requests, responses, commits, loads, ends].every(group => group.length === count)
    && [contexts, marks, watching].every(group => group.length === count + 1)
    && new Set(contexts.map(event => event.doc)).size === contexts.length
    && new Set(requests.map(event => event.request)).size === count, 'extra or missing navigation evidence')
  const source = contexts[count - 1]
  const replace = one('replace-login'), intent = one('renderer-intent')
  requireEvidence(ordered(reload, replace, intent, login) && belongs(replace, source)
    && intent.loader === source.loader && intent.target === 'login' && intent.reason === 'scriptInitiated' && intent.currentTab === true
    && login.navigationType === 'differentDocument' && login.candidate === source.doc
    && validId(login.loader) && login.loader !== owner.loader && login.loader !== reload.loader, 'ambiguous login navigation')
  const ended = all('bangent:login-ended').filter(event => belongs(event, source))
  const lock = all('locked').find(event => event.seq > clear.seq && belongs(event, source))
  requireEvidence(!!lock && ended.length === 1 && lock.seq < replace.seq && ordered(watching[count - 1], ended[0], replace)
    && !all('unlocked').some(event => belongs(event, source) && event.seq > lock.seq), 'login before retirement')
  const signals = all('reload')
  requireEvidence(signals.length <= 1 && signals.every(event => belongs(event, owner) && ordered(call, event, ends[0])), 'unexpected reload signal')
  requireEvidence(!events.some(event => ['getItem', 'removeItem', 'reading-cleared'].includes(event.kind) && !belongs(event, owner))
    && all('removeItem').length === all('reading-cleared').length && all('removeItem').length <= 1, 'unexpected storage access')
  if (loginFirst) {
    requireEvidence(!signals.length && ordered(reload, lock, one('removeItem'), one('reading-cleared'), ended[0]), 'unverified login-first retirement')
  } else {
    document(1, login, 'login')
    requireEvidence(ordered(loads[0], ends[1], commits[1]), 'session did not reach load')
    if (loss === 'revoke') {
      const checks = all('identity').filter(event => event.loader === reload.loader)
      requireEvidence(checks.length === 1 && checks[0].status === 401 && ordered(loads[0], one('reload-return'), checks[0], ended[0]), 'missing revoked session check')
    }
  }
  if (checkpoint === 'load') {return proof}
  const returned = one('reload-return'), ready = one('login-ready')
  requireEvidence(ordered(loads[0], returned, ready) && returned.path === proof.path && returned.loader === proof.loader
    && returned.doc === proof.doc && returned.request === proof.request && belongs(ready, contexts[count])
    && ordered(loads[count - 1], ready) && !events.some(event => belongs(event, contexts[count])
      && ['pagehide', 'bangent:login-ended', 'bangent:login-changed', 'locked'].includes(event.kind)), 'unverified login readiness')
  for (const event of events) {
    if (!('doc' in event) || event === returned) {continue}
    const index = contexts.findIndex(context => belongs(event, context))
    requireEvidence(index >= 0 && event.seq >= contexts[index].seq && (!ends[index] || event.seq <= ends[index].seq), 'stale document signal')
  }
  return proof
}
