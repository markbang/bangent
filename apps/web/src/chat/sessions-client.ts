import type { UIMessage } from 'ai'
import { apiFetch } from '../api-fetch'

export type SessionSummary = { id: string; title: string }

export type SessionListEntry = SessionSummary & { hasMessages: boolean }

export type SessionState = { session: SessionSummary; messages: UIMessage[]; draft: string; model: string }

export type SessionUpdate = Pick<SessionState, 'messages' | 'draft' | 'model'>

export class SessionApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init)
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
    throw new SessionApiError(
      response.status,
      body?.error?.code ?? 'unknown',
      body?.error?.message ?? `${init?.method ?? 'GET'} ${path} failed with ${response.status}.`,
    )
  }
  return (await response.json()) as T
}

const json = (method: string, body: unknown, init?: RequestInit): RequestInit => ({
  ...init,
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

const sessionPath = (id: string) => `/api/sessions/${encodeURIComponent(id)}`

export async function listSessions(): Promise<SessionListEntry[]> {
  return (await request<{ sessions: SessionListEntry[] }>('/api/sessions')).sessions
}

export async function createSession(options: { title?: string; model?: string } = {}): Promise<SessionSummary> {
  return (await request<{ session: SessionSummary }>('/api/sessions', json('POST', options))).session
}

/** Resolves undefined when the session does not exist. */
export async function getSession(id: string): Promise<SessionState | undefined> {
  try {
    return await request<SessionState>(sessionPath(id))
  } catch (error) {
    if (error instanceof SessionApiError && (error.status === 404 || error.status === 400)) return undefined
    throw error
  }
}

export async function saveSession(id: string, update: SessionUpdate, init?: RequestInit): Promise<SessionState> {
  return request<SessionState>(sessionPath(id), json('PUT', update, init))
}

export async function deleteSession(id: string): Promise<void> {
  await request<{ ok: true }>(sessionPath(id), { method: 'DELETE' })
}

/** Titles the session from its first message; resolves undefined when the session is gone. */
export async function autoTitleSession(id: string, text: string): Promise<SessionSummary | undefined> {
  try {
    return (await request<{ session: SessionSummary }>(`${sessionPath(id)}/auto-title`, json('POST', { text }))).session
  } catch (error) {
    if (error instanceof SessionApiError && error.status === 404) return undefined
    throw error
  }
}

/** An empty title falls back to the automatic title, else the first message, else Untitled. */
export async function renameSession(id: string, title: string): Promise<SessionSummary> {
  return (await request<{ session: SessionSummary }>(sessionPath(id), json('PATCH', { title }))).session
}
