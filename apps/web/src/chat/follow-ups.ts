import { ApiError } from '@bangent/sdk'
import type { AgentMessage, Client, FollowUp, FollowUpAction } from '@bangent/sdk'
import { combineAbortSignals } from './combine-abort-signals'

export function lastFollowUpActivity(messages?: ReadonlyArray<AgentMessage>) {
  if (!messages) {return}
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if ((message.role === 'custom' && message.customType === 'bangent-follow-up') ||
      (message.role === 'toolResult' && message.toolName === 'follow_up')) {return message}
  }
}

function usable(items: Array<FollowUp>) {
  return Array.isArray(items) && new Set(items.map(item => item.id)).size === items.length && items.every(item =>
    typeof item.id === 'string' && item.id && typeof item.version === 'string' && item.version && typeof item.paused === 'boolean' &&
    (item.kind === 'digest' ? typeof item.daily === 'string' && typeof item.timeZone === 'string' :
      item.kind === 'ci_until_green' && typeof item.repo === 'string' && Number.isSafeInteger(item.pr) && Number.isSafeInteger(item.expires)))
}

export type FollowUpState =
  | { status: 'loading' | 'saving' | 'unavailable' | 'conflict' | 'unconfirmed' }
  | { status: 'ready'; items: Array<FollowUp>; cancelled?: true }
  | { status: 'review'; item: FollowUp; action: FollowUpAction['action'] }

type Sessions = Pick<Client['sessions'], 'followUps' | 'changeFollowUp'>

/** Scoped to one opening. A stream update during a write supersedes its response, not the write itself. */
export function followUpList(sessions: Sessions, session: string, current: () => boolean, show: (state: FollowUpState) => void) {
  let state: FollowUpState = { status: 'loading' }
  let request: AbortController | undefined
  let consent: AbortSignal | undefined
  let invalidated = false
  let closed = false
  const live = () => !closed && current()
  function publish(next: FollowUpState) {
    state = next
    show(next)
  }
  async function refresh() {
    if (!live()) {return}
    if (state.status === 'saving') {invalidated = true; return}
    request?.abort()
    request = new AbortController()
    const { signal } = request
    publish({ status: 'loading' })
    try {
      const { items } = await sessions.followUps(session, { signal })
      if (signal.aborted || !live()) {return}
      publish(usable(items) ? { status: 'ready', items } : { status: 'unavailable' })
    } catch {
      if (!signal.aborted && live()) {publish({ status: 'unavailable' })}
    }
  }
  let previous: Array<FollowUp> = []
  function review(item: FollowUp, action: FollowUpAction['action'], permission: AbortSignal) {
    if (!live() || state.status !== 'ready' || !state.items.includes(item) || permission.aborted) {return}
    previous = state.items
    consent = permission
    publish({ status: 'review', action, item })
  }
  function back() {
    if (live() && state.status === 'review') {publish({ status: 'ready', items: previous })}
  }
  async function confirm() {
    if (!live() || state.status !== 'review') {return}
    if (!consent || consent.aborted) {publish({ status: 'conflict' }); return}
    const { item: { id, version }, action } = state
    request = new AbortController()
    const { signal, dispose } = combineAbortSignals(request.signal, consent)
    invalidated = false
    publish({ status: 'saving' })
    try {
      const { items } = await sessions.changeFollowUp(session, { id, version, action }, { signal })
      if (!live()) {return}
      signal.throwIfAborted()
      if (!usable(items)) {publish({ status: 'unconfirmed' }); return}
      const updated = items.find(item => item.id === id)
      if (updated ? action === 'cancel' || updated.version === version || updated.paused !== (action === 'pause') : action === 'pause') {
        publish({ status: 'unconfirmed' })
      } else if (invalidated) {
        state = { status: 'loading' }
        await refresh()
      } else {
        publish({ status: 'ready', items, ...(action === 'cancel' && { cancelled: true }) })
      }
    } catch (error) {
      if (live()) {publish({ status: error instanceof ApiError && error.status === 409 ? 'conflict' : 'unconfirmed' })}
    } finally {dispose()}
  }
  // A list event can race a review, the response to our own write, or a rejected confirmation.
  function changed(id: string, version: string) {
    if (!live() || state.status === 'conflict' || state.status === 'unconfirmed') {return}
    if (state.status === 'review') {
      if (state.item.id === id && state.item.version !== version) {publish({ status: 'conflict' })}
      return
    }
    if (state.status === 'ready' && state.items.some(item => item.id === id && item.version === version)) {return}
    void refresh()
  }
  return { refresh, changed, review, back, confirm, close() {closed = true; request?.abort()} }
}
