const segment = encodeURIComponent

/** Every `/api` route a client calls. The server's route patterns are the same paths with `:param` in place of each argument. */
export const paths = {
  health: '/api/health',
  authState: '/api/auth/state',
  setup: '/api/auth/setup',
  login: '/api/auth/login',
  logout: '/api/auth/logout',
  me: '/api/auth/me',
  config: '/api/config',
  settings: '/api/settings',
  settingsProvider: (provider: string) => `/api/settings/providers/${segment(provider)}`,
  settingsModel: '/api/settings/model',
  sessions: '/api/sessions',
  session: (sessionId: string) => `/api/sessions/${segment(sessionId)}`,
  autoTitle: (sessionId: string) => `/api/sessions/${segment(sessionId)}/auto-title`,
  attachments: (sessionId: string) => `/api/sessions/${segment(sessionId)}/attachments`,
  attachment: (sessionId: string, attachmentId: string) => `/api/sessions/${segment(sessionId)}/attachments/${segment(attachmentId)}`,
  changes: (sessionId: string) => `/api/sessions/${segment(sessionId)}/changes`,
  applyChanges: (sessionId: string) => `/api/sessions/${segment(sessionId)}/changes/apply`,
  discardChanges: (sessionId: string) => `/api/sessions/${segment(sessionId)}/changes/discard`,
  chat: '/api/chat',
  run: (runId: string) => `/api/chat/${segment(runId)}`,
  stopRun: (runId: string) => `/api/chat/${segment(runId)}/stop`,
  approval: (runId: string, requestId: string) => `/api/chat/${segment(runId)}/approvals/${segment(requestId)}`,
  files: '/api/files',
} as const
