import { api } from '../api'

export type { Change } from '@bangent/sdk'

/** None for a session that runs on no layer. */
export const getChanges = (sessionId: string) => api.changes.list(sessionId)

export const applyChanges = (sessionId: string, options: { paths?: string[]; overwrite?: boolean } = {}) => api.changes.apply(sessionId, options)

export const discardChanges = (sessionId: string, paths?: string[]) => api.changes.discard(sessionId, paths)
