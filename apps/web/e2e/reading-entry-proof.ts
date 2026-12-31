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

const documentSignals = new Set(['context', 'context-end', 'marked', 'unmarked', 'watching-storage', 'focus', 'pagehide', 'pageshow',
  'locked', 'unlocked', 'cookie-change', 'bangent:login-ended', 'bangent:login-changed', 'getItem', 'removeItem', 'reading-cleared',
  'reload', 'replace-login', 'login-ready', 'sample-start', 'sample', 'control-present', 'login-submit', 'replace-home', 'home-ready'])
const navigationSignals = new Set(['current', 'clear-start', 'clear-done', 'revoke-start', 'revoke-done', 'reload-call', 'reload-ack', 'reload-return',
  'renderer-intent', 'start', 'request', 'response', 'finished', 'document-failed', 'commit', 'load', 'identity-request', 'identity', 'sign-in-request', 'sign-in'])

function ownerLoss(events: Array<EntryEvent>, owner: EntryEvent, clear: EntryEvent, lock: EntryEvent, ended: EntryEvent) {
  const samples = events.filter(event => event.kind === 'sample')
  const before = samples[0]
  const armed = events.filter(event => event.kind === 'sample-start')
  requireEvidence(armed.length === 1 && belongs(armed[0], owner) && ordered(armed[0], before, clear)
    && before.inert === false && before.hidden === false && before.noText === false && before.noChat === false
    && samples.every(event => belongs(event, owner)), 'unobserved private chat')
  const changed = events.filter(event => event.kind === 'bangent:login-changed')
  requireEvidence(changed.length === 1 && belongs(changed[0], owner) && clear.seq < changed[0].seq, 'unconfirmed cookie loss')
  const after = samples.filter(event => event.seq > lock.seq)
  requireEvidence(after.some(event => event.seq > ended.seq) && after.every(event => event.inert === true
    && event.hidden === true && event.neutralTitle === true && event.noText === true && event.noTitle === true), 'unverified owner masking')
  // document(0) and the lifetime checks bound these samples at the owner's context-end, which can precede React's unmount.
  const unmounted = samples.findIndex(event => event.noChat === true)
  requireEvidence(samples.every((event, i) => event.noChat === (unmounted !== -1 && i >= unmounted)), 'revived owner workspace')
}

// A load is an intermediate checkpoint. Only the complete stream, including sign-in for cookie loss, can pass.
export function reloadEvidence(log: EntryLog, loss: Loss, checkpoint: 'load' | 'ready' | 'home' = 'ready') {
  const { owner, clear, cleared } = original(log, loss)
  const { events } = log
  const all = (kind: string) => events.filter(event => event.kind === kind)
  const one = (kind: string) => {
    const matches = all(kind)
    requireEvidence(matches.length === 1, `expected one ${kind}`)
    return matches[0]
  }
  const failure = events.find(event => !documentSignals.has(event.kind) && !navigationSignals.has(event.kind))
  requireEvidence(!failure, `unexpected or failed event at ${failure?.seq}`)
  const call = one('reload-call'), ack = one('reload-ack')
  const starts = all('start')
  requireEvidence(ordered(cleared, call, ack) && call.loader === owner.loader && cleared.seq + 1 === call.seq, 'ambiguous reload command')
  const requests = all('request')
  const responses = all('response')
  const commits = all('commit')
  const [initial, ...loads] = all('load')
  requireEvidence(initial?.loader === owner.loader && initial.seq < clear.seq, 'missing original load')
  if (checkpoint === 'load' && !loads.length) {return}
  const reloads = starts.filter(event => event.target === 'session')
  const [reload] = reloads
  requireEvidence(reloads.length === 1 && ordered(call, reload, commits[0]) && reload.navigationType === 'reload'
    && starts.every(event => event.fresh === true && validId(event.loader) && event.loader !== owner.loader)
    && new Set(starts.map(event => event.loader)).size === starts.length, 'missing or ambiguous browser reload')

  const contexts = all('context')
  const ends = all('context-end')
  const marks = events.filter(event => event.kind === 'marked' || event.kind === 'unmarked')
  const watching = all('watching-storage')
  requireEvidence(validId(owner.doc) && validId(owner.loader) && marks[0] === owner && belongs(owner, contexts[0])
    && ordered(one('current'), contexts[0], owner, watching[0], clear) && belongs(watching[0], owner)
    && all('unlocked').some(event => belongs(event, owner) && ordered(owner, event, watching[0])), 'unobserved owner')
  const finished = all('finished')
  const document = (index: number, target: 'login' | 'session' | 'home') => {
    const commit = commits[index], load = loads[index]
    const start = starts.find(event => event.loader === commit?.loader)
    const request = requests.find(event => event.loader === commit?.loader)
    const response = responses.find(event => event.loader === commit?.loader)
    const done = finished.find(event => event.request === request?.request)
    const context = contexts[index + 1], mark = marks[index + 1], watch = watching[index + 1]
    requireEvidence(!!start && !!request && !!response && !!done && ordered(start, request, response, commit, context, mark, watch, load)
      && ordered(response, done, load) && [start, request, response, commit].every(event => event.target === target)
      && [context, load].every(event => event.loader === start.loader)
      && validId(request.request) && request.request === response.request && response.status === 200
      && request.initiator === (target === 'session' ? 'other' : 'script'), `incomplete ${target} navigation`)
    requireEvidence(ordered(response, ends[index], commit) && belongs(ends[index], contexts[index])
      && validId(context.doc) && belongs(mark, context) && belongs(watch, context)
      && mark.kind === (target === 'session' ? 'marked' : 'unmarked'), `wrong ${target} document`)
    return { loader: start.loader, request: request.request, doc: context.doc }
  }
  // Receipt order across the browser and renderer is flaky. Follow the actual commits, not the first intent or request.
  const loginFirst = commits[0]?.target === 'login'
  requireEvidence(!loginFirst || loss === 'clear', 'control requires the original session reload')
  const first = document(0, loginFirst ? 'login' : 'session')
  const proof = { ...first, path: loginFirst ? 'login-first' : 'session' }
  if (!loginFirst && checkpoint === 'load') {return proof}

  const home = checkpoint === 'home'
  const loginIndex = loginFirst ? 1 : 2
  const count = loginIndex + Number(home)
  const failures = all('document-failed')
  requireEvidence([responses, commits, loads, ends, finished].every(group => group.length === count)
    && [contexts, marks, watching].every(group => group.length === count + 1)
    && new Set(contexts.map(event => event.doc)).size === contexts.length
    && new Set(commits.map(event => event.loader)).size === count
    && requests.length === count + failures.length, 'extra or missing navigation evidence')
  for (const event of events) {
    if (event.kind === 'reload-return') {continue}
    if (!documentSignals.has(event.kind)) {
      requireEvidence(!('doc' in event), `misattributed navigation at ${event.seq}`)
      continue
    }
    const index = contexts.findIndex(context => belongs(event, context))
    requireEvidence(index >= 0 && event.seq >= contexts[index].seq && (!ends[index] || event.seq <= ends[index].seq),
      `missing or stale document at ${event.seq}`)
  }
  const source = contexts[loginIndex - 1], login = contexts[loginIndex]
  const replaces = events.filter(event => event.kind === 'replace-login' || event.kind === 'replace-home')
  const intents = all('renderer-intent')
  const scripts = starts.filter(event => event !== reload)
  const ownerReplace = replaces.find(event => belongs(event, owner))
  const overlap = !loginFirst && !!ownerReplace
  const sources = [source]
  if (overlap) {sources.unshift(contexts[0])}
  if (home) {sources.push(login)}
  requireEvidence((!overlap || loss === 'clear') && [replaces, intents, scripts].every(group => group.length === sources.length),
    'ambiguous script navigation count')
  // Match each trusted replacement to a single browser start in its live document.
  // Only the owner's competing reload may interleave with these script navigations.
  for (const [index, start] of scripts.entries()) {
    const replace = replaces[index], intent = intents[index], from = sources[index]
    const target = from === login ? 'home' : 'login'
    requireEvidence(ordered(clear, replace, intent, start, ends[contexts.indexOf(from)])
      && belongs(replace, from) && replace.kind === `replace-${target}` && intent.loader === from.loader
      && intent.target === target && intent.reason === 'scriptInitiated' && intent.currentTab === true
      && start.target === target && start.navigationType === 'differentDocument'
      && !all('pagehide').some(event => belongs(event, from) && event.seq < start.seq)
      && (overlap && index === 0 ? start.loader !== login.loader : start.loader === (target === 'home' ? contexts[count] : login).loader),
    'ambiguous script navigation')
  }
  // A superseded start may not reach the network. If it did, account for exactly that uncommitted request,
  // bracketed by the real competition and a successful replacement. CDP does not identify the cancelling party.
  const competing = loginFirst ? reload : overlap ? scripts[0] : undefined
  const pending = requests.filter(event => !commits.some(commit => commit.loader === event.loader))
  requireEvidence(ordered(call, reload, ends[0]) && failures.length === pending.length && failures.length <= 1, 'unmatched navigation failure')
  if (pending.length) {
    const [request] = pending, [failure] = failures
    requireEvidence(loss === 'clear' && !!competing && !!ownerReplace && ownerReplace.seq < failure.seq
      && ordered(competing, request, failure, ends[0]) && call.seq < failure.seq
      && competing.loader === request.loader && request.target === competing.target && validId(request.request)
      && request.initiator === (loginFirst ? 'other' : 'script') && failure.request === request.request && failure.canceled === true
      && failure.blocked === false && failure.aborted === true && failure.error === 'net::ERR_ABORTED', 'unaccounted competing document request')
  }
  const signals = all('reload')
  requireEvidence(signals.length <= 1 && signals.every(event => belongs(event, owner) && ordered(call, event, ends[0])), 'unexpected reload signal')
  const endings = all('bangent:login-ended')
  const retirement = (context: EntryEvent, after: EntryEvent) => {
    const ended = endings.filter(event => belongs(event, context))
    const lock = all('locked').find(event => belongs(event, context))
    const replace = replaces.find(event => belongs(event, context))
    requireEvidence(!!lock && ended.length === 1 && ordered(after, lock, ended[0]) && (!replace || ordered(ended[0], replace)),
      'missing lock or out-of-order retirement')
    requireEvidence(!all('unlocked').some(event => belongs(event, context) && event.seq > lock.seq), 'retiring document unlocked again')
    return { lock, ended: ended[0] }
  }
  const controls = all('control-present')
  requireEvidence(!all('getItem').length && endings.length === Number(loss === 'clear') + Number(!loginFirst) + Number(home),
    'unexpected storage read or retirement')
  if (loss === 'clear') {
    const { lock, ended } = retirement(owner, clear)
    const remove = one('removeItem'), removed = one('reading-cleared')
    requireEvidence(ordered(lock, remove, removed, ended) && belongs(remove, owner) && belongs(removed, owner)
      && controls.length === contexts.length && contexts.every((context, i) => belongs(controls[i], context) && ordered(marks[i], controls[i], watching[i])),
    'unverified owner position removal or missing independent position')
    ownerLoss(events, owner, clear, lock, ended)
    requireEvidence(!!ownerReplace || ordered(signals[0], ended) || all('pagehide').some(event => belongs(event, owner) && ordered(call, event, ended)),
      'owner did not defer to the reload')
  } else {
    requireEvidence(!home && !ownerReplace && !controls.length && !all('removeItem').length && !all('reading-cleared').length,
      'unexpected position removal after revocation')
  }
  if (!loginFirst) {
    document(1, 'login')
    const { ended } = retirement(source, watching[1])
    requireEvidence(ordered(loads[0], ends[1], commits[1]), 'session did not reach load before leaving')
    if (loss === 'revoke') {
      const checks = all('identity').filter(event => event.loader === reload.loader)
      requireEvidence(checks.length === 1 && ordered(loads[0], one('reload-return'), checks[0], ended), 'missing revoked session check')
    }
  }
  const queries = all('identity-request'), answers = all('identity')
  const exchanges = [...requests, ...queries, ...all('sign-in-request')]
  requireEvidence(queries.length === answers.length && new Set(queries.map(event => event.loader)).size === queries.length
    && new Set(exchanges.map(event => event.request)).size === exchanges.length, 'ambiguous identity exchange')
  for (const query of queries) {
    const index = contexts.findIndex(context => context.loader === query.loader)
    const answer = answers.find(event => event.request === query.request)
    requireEvidence(index > 0 && validId(query.request) && !!answer && answer.loader === query.loader
      && (loss === 'revoke' ? answer.status === 401 : home && index >= loginIndex && answer.status === 200)
      && ordered(watching[index], query, answer, ends[index] ?? one(home ? 'home-ready' : 'login-ready')), 'missing matching identity response')
  }
  requireEvidence(['sign-in-request', 'sign-in', 'login-submit', 'home-ready'].every(kind => all(kind).length === Number(home)), 'unexpected sign-in')
  if (checkpoint === 'load') {return proof}
  const returned = one('reload-return'), ready = one('login-ready')
  requireEvidence(ordered(loads[0], returned, ready) && ack.seq < returned.seq && returned.path === proof.path && returned.loader === proof.loader
    && returned.doc === proof.doc && returned.request === proof.request && belongs(ready, login)
    && ordered(loads[loginIndex - 1], ready) && !events.some(event => belongs(event, login)
      && (event.kind === 'bangent:login-changed' || event.kind === 'locked'
        || ((!home || event.seq <= ready.seq) && ['pagehide', 'bangent:login-ended'].includes(event.kind)))), 'unverified login readiness')
  if (home) {
    document(loginIndex, 'home')
    const submit = one('login-submit'), post = one('sign-in-request'), result = one('sign-in')
    const end = endings.find(event => belongs(event, login)), used = one('home-ready')
    requireEvidence(!!end && belongs(submit, login) && [post, result].every(event => event.loader === login.loader)
      && validId(post.request) && result.request === post.request && result.status === 200 && queries.length === 2
      && ordered(ready, submit, post, result, queries[0], answers[0], end, one('replace-home'))
      && belongs(used, contexts[count]) && ordered(loads[loginIndex], used) && answers[1].seq < used.seq
      && !events.some(event => belongs(event, contexts[count]) && ['pagehide', 'bangent:login-changed'].includes(event.kind)),
    'unverified sign-in or home')
  }
  return proof
}
