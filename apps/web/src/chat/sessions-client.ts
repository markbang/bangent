import { ApiError, type CallOptions, type SessionState, type SessionSummary, type SessionUpdate } from '@bangent/sdk'
import { api } from '../api'

export type { SessionListEntry, SessionState, SessionSummary, SessionUpdate } from '@bangent/sdk'

export const listSessions = () => api.sessions.list()

export const createSession = (options: { title?: string; model?: string } = {}) => api.sessions.create(options)

/** Resolves undefined when the session does not exist. */
export async function getSession(id: string): Promise<SessionState | undefined> {
  try {
    return await api.sessions.get(id)
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return undefined
    throw error
  }
}

export const saveSession = (id: string, update: SessionUpdate, options?: CallOptions) => api.sessions.save(id, update, options)

export const deleteSession = (id: string) => api.sessions.delete(id)

/** Titles the session from its first message; resolves undefined when the session is gone. */
export async function autoTitleSession(id: string, text: string): Promise<SessionSummary | undefined> {
  try {
    return await api.sessions.autoTitle(id, text)
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined
    throw error
  }
}

/** An empty title falls back to the automatic title, else the first message, else Untitled. */
export const renameSession = (id: string, title: string) => api.sessions.rename(id, title)
