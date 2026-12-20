import type { SessionListEntry as Session } from '@bangent/sdk'

export const recentSessionLimit = 3

/** Existing, non-empty sessions in the project being composed for, newest first. */
export function recentSessionsForProject(sessions: ReadonlyArray<Session>, project: string): Array<Session> {
  return sessions.filter((session) => !session.archived && session.project === project && session.hasMessages).slice(0, recentSessionLimit)
}
