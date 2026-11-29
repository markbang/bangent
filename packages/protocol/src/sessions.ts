import type { UIMessage } from 'ai'

/** Follow the configured model for each prompt instead of pinning this chat to a provider/id. */
export const defaultModel = 'default'

export type SessionSummary = { id: string; title: string }

export type SessionListEntry = SessionSummary & { hasMessages: boolean }

export type SessionList = { sessions: SessionListEntry[] }

export type SessionState = { session: SessionSummary; messages: UIMessage[]; draft: string; model: string }

export type SessionUpdate = { messages: UIMessage[]; draft: string; model: string }

export type CreateSessionBody = { title?: string; model?: string }

/** `""` falls back to the automatic title, else the first message, else Untitled. */
export type RenameSessionBody = { title: string }

export type AutoTitleBody = { text: string }

export type SessionAnswer = { session: SessionSummary }

export const maxAttachmentBytes = 10 * 1024 * 1024

export type AttachmentReference = { id: string; filename: string; mediaType: string; size: number; url: string }

export type AttachmentAnswer = { attachment: AttachmentReference }
