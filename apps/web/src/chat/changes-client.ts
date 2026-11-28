import { apiFetch } from '../api-fetch'

/** A path the chat added, changed or deleted against the main folder; `conflict`: main changed it too since. */
export type Change = { path: string; kind: 'added' | 'modified' | 'deleted'; dir: boolean; conflict: boolean }

const path = (sessionId: string, action?: 'apply' | 'discard') => `/api/sessions/${encodeURIComponent(sessionId)}/changes${action ? `/${action}` : ''}`

async function request(url: string, init?: RequestInit): Promise<Change[]> {
  const response = await apiFetch(url, init)
  const body = (await response.json().catch(() => null)) as { changes?: Change[]; error?: { message?: string } } | null
  if (!response.ok) throw new Error(body?.error?.message ?? `${init?.method ?? 'GET'} ${url} failed with ${response.status}.`)
  return body?.changes ?? []
}

const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** None for a session that runs on no layer. */
export const getChanges = (sessionId: string) => request(path(sessionId))

export const applyChanges = (sessionId: string, options: { paths?: string[]; overwrite?: boolean } = {}) => request(path(sessionId, 'apply'), post(options))

export const discardChanges = (sessionId: string, paths?: string[]) => request(path(sessionId, 'discard'), post(paths ? { paths } : {}))
