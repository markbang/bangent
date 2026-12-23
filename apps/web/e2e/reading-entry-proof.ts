type Field = string | number | boolean
export type EntryEvent = { seq: number; kind: string; [field: string]: Field }
export type EntryLog = { events: Array<EntryEvent>; dropped: number }

function requireEvidence(condition: boolean, message: string): asserts condition {
  if (!condition) {throw new Error(`reading entry: ${message}`)}
}

function original({ events, dropped }: EntryLog) {
  requireEvidence(dropped === 0 && events.every((event, index) => event.seq === index + 1), 'incomplete event stream')
  requireEvidence(!events.some(event => ['detach', 'unavailable', 'redirect', 'sample-error'].includes(event.kind)), 'lost observation')
  const current = events[0]
  const marked = events.find(event => event.kind === 'marked')
  const clear = events.find(event => event.kind === 'clear-start')
  const cleared = events.find(event => event.kind === 'clear-done')
  requireEvidence(!!clear && !!cleared && clear.seq < cleared.seq, 'missing cookie boundary')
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

// Validate the entire stream again after sign-in: a second reload or late failure must still fail.
export function reloadEvidence(log: EntryLog) {
  const { owner, clear, cleared } = original(log)
  const { events } = log
  const all = (kind: string) => events.filter(event => event.kind === kind)
  const call = all('reload-call')[0]
  const starts = all('start')
  const reloads = starts.filter(event => event.navigationType === 'reload')
  const reload = reloads[0]
  const requests = all('request')
  const commits = all('commit')
  const failures = all('failed')
  const failure = failures.at(-1)
  requireEvidence(call && call.seq > cleared.seq && all('reload-call').length === 1 && !all('reload-error').length, 'missing or failed reload command')
  requireEvidence(reloads.length <= 1 && !starts.some(event => event.navigationType === 'reloadBypassingCache'), 'second reload')
  if (failure) {
    const login = starts[0]
    const intent = all('renderer-intent')[0]
    const request = requests[0]
    const replace = all('replace-login').find(event => event.doc === owner.doc)
    // Only the old page's uncommitted, bare /login replace may be superseded. CDP doesn't report causality.
    requireEvidence(failures.length === 1 && failure.canceled === true && failure.aborted === true
      && failure.error === 'net::ERR_ABORTED' && failure.seq > call.seq
      && login && login.target === 'login' && login.navigationType === 'differentDocument' && login.candidate === owner.doc
      && login.loader !== owner.loader && (!reload || (login.loader !== reload.loader && failure.seq < reload.seq))
      && !!replace && replace.loader === owner.loader && clear.seq < replace.seq && replace.seq < login.seq
      && all('locked').some(event => event.doc === owner.doc && event.seq > clear.seq && event.seq < replace.seq)
      && intent && intent.loader === owner.loader && intent.target === 'login' && intent.reason === 'scriptInitiated'
      && intent.currentTab === true && intent.seq < login.seq && request && request.loader === login.loader && request.initiator === 'script'
      && request.target === 'login' && login.seq < request.seq && request.seq < failure.seq && request.request === failure.request
      && !commits.some(event => event.loader === login.loader), `document request ${failure.request} failed: ${failure.error}`)
  }
  if (!reload) {
    requireEvidence(!commits.length, 'document committed without browser reload')
    return
  }
  requireEvidence(reload.seq > call.seq && reload.target === 'session' && reload.loader !== owner.loader
    && starts.indexOf(reload) === failures.length && all('renderer-intent').filter(event => event.seq < reload.seq).length === failures.length,
    'ambiguous browser reload')
  const load = all('load').find(event => event.loader === reload.loader)
  requireEvidence(!load || !!commits.length, 'load without reload commit')
  const request = requests[failures.length]
  if (!request && !commits.length) {return}
  requireEvidence(request && request.loader === reload.loader && request.seq > reload.seq && request.target === 'session'
    && request.initiator === 'other' && requests.filter(event => event.loader === reload.loader).length === 1,
    'wrong reload request')
  const commit = commits[0]
  if (!commit) {return}
  const responses = all('response').filter(event => event.request === request.request)
  const response = responses[0]
  requireEvidence(responses.length === 1 && response.loader === reload.loader && response.target === 'session'
    && response.seq > request.seq && response.seq < commit.seq && response.status === 200, 'missing reload response')
  requireEvidence(commit.loader === reload.loader && commit.target === 'session' && commits.length <= 2
    && (!commits[1] || (commits[1].target === 'login' && commits[1].loader !== reload.loader)), 'wrong document committed')
  if (!load && !commits[1]) {return}
  requireEvidence(!!load && load.seq > commit.seq && (!commits[1] || load.seq < commits[1].seq), 'reload did not reach load')
  const context = all('context').find(event => event.loader === reload.loader)
  const marked = all('marked').find(event => event.loader === reload.loader)
  requireEvidence(!!context && context.seq > commit.seq && context.doc !== owner.doc && !!marked && marked.doc === context.doc
    && !all('context-end').some(event => event.doc === marked.doc && event.seq < load.seq)
    && marked.seq > context.seq && marked.seq < load.seq && all('watching-storage').some(event => event.doc === marked.doc
      && event.loader === reload.loader && event.seq > marked.seq && event.seq < load.seq), 'unverified reloaded private document')
  return { loader: reload.loader, request: request.request, doc: marked.doc, supersededLogin: failure?.request ?? false }
}
