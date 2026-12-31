import { isSessionPage } from '@bangent/sdk'
import type { Client, FirstMemoryResult, MemoryChange, MemoryExcerpt, MemoryPage, MemoryView, PromptBody, SessionSummary } from '@bangent/sdk'
import { readablePrompt } from './memory-text'
import type { Choice } from './project-memory'

export type MemoryInterruption = 'unknown' | 'unavailable'
export type MemoryEntry = {
  id: string
  project: string
  dialog?: FirstMemoryResult | { status: 'checking' }
  sources?: ReadonlyMap<string, ReadonlyArray<MemoryExcerpt>>
  review?: Choice
  saving?: boolean
  restore?: Choice
  notice?: 'forgotten' | 'cleared' | 'unknown'
}

export function sourceLink(item: MemoryExcerpt, untitled: string) {
  if (!isSessionPage(item.source)) {return}
  const title = readablePrompt(item.title ?? '')
  return { href: item.source, title: title && title !== 'Untitled' ? title : untitled }
}

// Each disclosed row can open a review. Only its source path is ever submitted.
function controls(result: FirstMemoryResult) {
  const sources = new Map<string, Array<MemoryExcerpt>>()
  if (result.status === 'empty' && result.canClear) {return sources}
  if (result.status !== 'available' || !result.memory.canForget) {return}
  for (const item of [...result.memory.pending, ...result.memory.matches]) {
    if (isSessionPage(item.source)) {sources.set(item.source, [...sources.get(item.source) ?? [], item])}
  }
  return sources
}

function stillPresent(answer: FirstMemoryResult, change: MemoryChange) {
  if (answer.status !== 'available') {return change.action === 'clear' && answer.status === 'empty' && answer.canClear}
  const { summary, pending, matches } = answer.memory
  return change.action === 'clear' || !!summary || [...pending, ...matches].some(item => item.source === change.source)
}

/** One visit, not a map of sessions. Only the transition from creation to its own chat can carry the stream. */
export function createFirstMemory() {
  let active: AbortController | undefined
  let login: (() => boolean) | undefined
  let destination: string | undefined
  let entry: MemoryEntry | undefined
  let view: MemoryView | 'waiting' | undefined
  const listeners = new Set<(lost?: MemoryInterruption) => void>()
  const publish = (next: MemoryEntry | undefined, lost?: MemoryInterruption) => {
    entry = next
    for (const listener of listeners) {listener(lost)}
  }
  const retire = (lost?: MemoryInterruption) => {
    const previous = active
    active = undefined
    destination = undefined
    login = undefined
    view = undefined
    if (entry) {publish(undefined, lost)}
    previous?.abort()
  }
  const leave = () => retire()
  const interrupted = () => {
    const uncertain = entry?.saving || entry?.notice === 'unknown'
    retire(entry?.dialog ? uncertain ? 'unknown' : 'unavailable' : undefined)
  }
  const checkLogin = () => {
    if (login && !login()) {leave()}
  }
  const revoke = () => {
    const reading = view !== 'waiting' && active
    view = undefined
    if (entry?.dialog) {
      publish({ id: entry.id, project: entry.project, dialog: { status: 'unavailable' }, notice: entry.saving ? 'unknown' : undefined })
    }
    if (reading) {reading.abort()}
  }
  const prove = async (request: MemoryEntry, current: MemoryView, change?: MemoryChange) => {
    if (entry !== request || view !== current) {return}
    let answer: FirstMemoryResult | undefined
    try {answer = change ? await current.change?.(change) : await current.open()}
    catch {answer = undefined}
    checkLogin()
    if (entry !== request || view !== current) {return}
    if (!answer || answer.status === 'unavailable' || (change && stillPresent(answer, change))) {return revoke()}
    publish({
      id: request.id, project: request.project, dialog: answer,
      sources: current.change && controls(answer),
      notice: change ? change.action === 'clear' ? 'cleared' : 'forgotten' : undefined,
    })
  }
  const show = async () => {
    checkLogin()
    if (!entry || destination || entry.dialog) {return}
    const opening: MemoryEntry = { ...entry, dialog: { status: view ? 'checking' : 'unavailable' } }
    const current = view
    publish(opening)
    if (current && current !== 'waiting') {await prove(opening, current)}
  }
  const review = (choice: Choice) => {
    checkLogin()
    if (!entry?.sources || entry.review || (choice !== 'clear' && !entry.sources.get(choice.source)?.includes(choice))) {return}
    publish({ ...entry, review: choice, notice: undefined, restore: undefined })
  }
  const confirm = async (reviewed: MemoryEntry) => {
    checkLogin()
    if (entry !== reviewed || !entry.review || entry.saving || !view || view === 'waiting') {return}
    const change: MemoryChange = entry.review === 'clear' ? { action: 'clear' } : { action: 'forget', source: entry.review.source }
    const current = view
    const saving = { ...entry, saving: true }
    publish(saving)
    await prove(saving, current, change)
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
          checkLogin()
          if (active !== controller || !entry || !view || next === view) {return}
          if (!next || view !== 'waiting') {return revoke()}
          view = next
          if (entry.dialog?.status === 'checking') {void prove(entry, next)}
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
      (session.project === entry.project && (session.archived || session.shared))) {
      if (id === entry.id) {leave()} else {interrupted()}
    }
  }
  return {
    begin, leave, interrupted, checkLogin, show, changed, review, confirm,
    pause() {
      checkLogin()
      // Keep the mounted row, not an outstanding private disclosure or mutation.
      if (entry?.saving || entry?.dialog?.status === 'checking') {revoke()}
    },
    cancel() {
      checkLogin()
      if (entry?.review && !entry.saving) {publish({ ...entry, restore: entry.review, review: undefined })}
    },
    hide() {
      if (entry?.saving) {return leave()}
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
    subscribe(listener: (lost?: MemoryInterruption) => void) {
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
