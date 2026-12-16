import type { Client, FirstMemoryResult, MemoryPage, MemoryView, PromptBody, SessionSummary } from '@bangent/sdk'

type Entry = { id: string; project: string; dialog?: FirstMemoryResult | { status: 'checking' } }

/** One visit, not a map of sessions. Only the transition from creation to its own chat can carry the stream. */
export function createFirstMemory() {
  let active: AbortController | undefined
  let login: (() => boolean) | undefined
  let destination: string | undefined
  let entry: Entry | undefined
  let view: MemoryView | 'waiting' | undefined
  const listeners = new Set<() => void>()
  const publish = (next: Entry | undefined) => {
    entry = next
    for (const listener of listeners) {listener()}
  }
  const leave = () => {
    const previous = active
    active = undefined
    destination = undefined
    login = undefined
    view = undefined
    if (entry) {publish(undefined)}
    previous?.abort()
  }
  const checkLogin = () => {
    if (login && !login()) {leave()}
  }
  const show = async () => {
    checkLogin()
    if (!entry || destination) {return}
    const opening: Entry = { ...entry, dialog: { status: view ? 'checking' : 'unavailable' } }
    publish(opening)
    if (!view || view === 'waiting') {return}
    const current = view
    const answer = await current.open().catch(() => ({ status: 'unavailable' }) as const)
    checkLogin()
    if (entry === opening && current === view) {publish({ ...opening, dialog: answer })}
  }
  const begin = (project: string, sameLogin: () => boolean) => {
    leave()
    const controller = new AbortController()
    active = controller
    login = sameLogin
    return (made: SessionSummary): MemoryPage | undefined => {
      checkLogin()
      if (active !== controller || entry) {return}
      if (made.project !== project || made.shared || made.archived) {leave(); return}
      destination = `/s/${made.id}`
      view = 'waiting'
      publish({ id: made.id, project })
      return {
        project, signal: controller.signal,
        update(next) {
          if (active !== controller || !entry || !view) {return}
          view = next
          if (entry.dialog) {void show()}
        },
      }
    }
  }
  const relevant = (id: string) => {
    if (id === entry?.id) {return true}
    const dialog = entry?.dialog
    if (dialog?.status !== 'available') {return false}
    const from = `/s/${id}`
    return dialog.memory.pending.some(item => item.source === from) || dialog.memory.matches.some(item => item.source === from)
  }
  const changed = (id: string, session: SessionSummary | null) => {
    if (!entry) {return}
    // A summary's dependencies aren't disclosed to the browser. A removal may affect the whole view.
    if (!session || (session.project !== entry.project && relevant(id)) ||
      (session.project === entry.project && (session.archived || session.shared))) {leave()}
  }
  return {
    begin, leave, checkLogin, show, changed,
    hide() {
      if (entry) {publish({ id: entry.id, project: entry.project })}
    },
    navigate(path: string) {
      if (path === destination) {destination = undefined}
      else {leave()}
    },
    listed(sessions: ReadonlyArray<SessionSummary>) {
      if (!entry) {return}
      for (const session of sessions) {
        if (relevant(session.id)) {changed(session.id, session)}
      }
    },
    snapshot: () => entry,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {listeners.delete(listener)}
    },
  }
}

/** Consume the page once, even if acceptance is lost. `deliver` still owns retries and receipt checks. */
export function promptAttempt(client: Pick<Client['sessions'], 'prompt' | 'firstPrompt'>, id: string, body: PromptBody & { requestId: string }, page?: MemoryPage) {
  return async () => {
    const first = page
    page = undefined
    if (!first || first.signal.aborted) {return client.prompt(id, body)}
    try {
      return await client.firstPrompt(id, body, first)
    } catch (error) {
      first.update(undefined)
      throw error
    }
  }
}
