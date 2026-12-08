import { createClient } from '@bangent/sdk'
import type { SessionSnapshot } from '@bangent/sdk'

/** Plain `fetch`: a guest's 401 here only means the page is not the owner's, so it must not leave for sign-in. */
const { sessions } = createClient()

let early: { sessionId: string; reply: Promise<SessionSnapshot | undefined> } | undefined

/** Starts reading a session's first page while the page still checks who is signed in. */
export function readEarly(sessionId: string): void {
  early = { sessionId, reply: sessions.get(sessionId, { compact: true }).catch(() => undefined) }
}

/** The early read for `sessionId`, once; `undefined` when there is none. A failed read answers `undefined`. */
export function takeEarly(sessionId: string): Promise<SessionSnapshot | undefined> | undefined {
  const taken = early
  early = undefined
  return taken?.sessionId === sessionId ? taken.reply : undefined
}
