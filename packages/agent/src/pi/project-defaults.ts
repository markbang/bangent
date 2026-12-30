import { expiredProjectDefault, projectDefaultLength, projectDefaultLimit, validProjectDefault } from '@bangent/protocol'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { toolLanguage } from './tool-language'
import type { ProjectBrief } from '../projects/project-brief'

export function validDefaultText(raw: string, redact: (text: string) => string) {
  const text = raw.trim()
  return validProjectDefault(raw) && redact(text) === text
}

const parameters = Type.Object({
  action: Type.Enum(['add', 'replace', 'remove'] as const),
  id: Type.Optional(Type.String({ description: 'For replace or remove: id from Confirmed project defaults.' })),
  text: Type.Optional(Type.String({ maxLength: projectDefaultLength, description: 'For add or replace: one concise preference in the user’s language. No secrets or permissions.' })),
  language: Type.Optional(Type.Enum(['zh', 'en'] as const)),
}, { additionalProperties: false })

const reply = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} })

export function registerProjectDefaults(pi: ExtensionAPI, store: ProjectBrief, project: string, sessionId: () => string, redact: (text: string) => string) {
  pi.registerTool({
    name: 'project_default', label: 'Project default', parameters,
    description: 'Ask the user to confirm one enduring preference for private chats in this project. Never grants permission to act.',
    promptSnippet: 'Confirm a standing project preference, change it or drop it.',
    promptGuidelines: [
      'Use project_default only when the current user explicitly asks for an ongoing preference, e.g. “以后周报先写风险”. Not for a one-off correction, inferred habits, history, files, or authorizations. Replace conflicting defaults rather than adding. To list, use Confirmed project defaults from context without IDs. Never claim a change without a successful tool result.',
    ],
    async execute(_call, input, signal, _update, ctx) {
      const session = sessionId()
      if (!store.privateChat(session)) {throw new Error('Use an unarchived private chat for project defaults.')}
      const defaults = store.defaults(session)
      const previous = defaults.find(item => item.id === input.id)
      const adding = input.action === 'add'
      const removing = input.action === 'remove'
      if (adding ? !!input.id : !previous) {throw new Error('Only replace/remove take an id. Use a current project default id.')}
      const text = input.text?.trim() || undefined
      if (removing ? !!input.text : !input.text || !validDefaultText(input.text, redact)) {
        throw new Error('Add or replace requires one line without secrets. Remove takes no text.')
      }
      if (defaults.some(item => item.text === text)) {return reply('Already saved. No changes made.')}
      if (adding && defaults.length >= projectDefaultLimit) {throw new Error('This project has 10 defaults. Replace or remove one first.')}
      const zh = toolLanguage(ctx, input.language) === 'zh'
      const title = removing ? (zh ? '移除项目偏好？' : 'Remove project default?') : (zh ? '今后在这个项目里沿用？' : 'Use by default in this project?')
      const scope = zh ? `${project} · 仅限私有对话` : `${project} · Private chats only`
      const change = previous && text ? `${previous.text}\n→ ${text}` : previous?.text ?? text
      const expired = new AbortController()
      const unsubscribe = previous && store.onDefaultChanged(previous.id, () => {
        // Sharing or archiving a waiting chat must not bring another chat's activity into it.
        if (!signal?.aborted && sessionId() === session && store.privateChat(session)) {expired.abort()}
      })
      let confirmed: boolean
      try {
        const dialog = signal ? AbortSignal.any([signal, expired.signal]) : expired.signal
        confirmed = await ctx.ui.confirm(title, `${scope}\n\n${change}`, { signal: dialog })
      } finally {
        unsubscribe?.()
      }
      if (expired.signal.aborted) {
        const reason = zh ? '项目偏好已更改或移除。确认已失效，本次未修改。' : 'Project default changed or was removed. Confirmation expired. No changes made here.'
        return { ...reply(reason), isError: true, details: expiredProjectDefault }
      }
      if (!confirmed || signal?.aborted || sessionId() !== session) {return reply('Not confirmed. No changes made.')}
      if (store.changeDefault(session, previous?.id, text) !== 'saved') {throw new Error('Chat or defaults changed. Check current project defaults before retrying.')}
      return reply(removing ? 'Removed project default.' : 'Saved project default.')
    },
  })
}
