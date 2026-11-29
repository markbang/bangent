import { defaultModel, modelKey, type SettingsView } from '@bangent/sdk'

export type Trigger = { kind: 'mention' | 'command'; start: number; end: number; query: string }

export type ComposerItem = { id: string; label: string; mono: boolean; insert: string; checked?: boolean; separated?: boolean }

export type SlashCommand = 'model' | 'clear' | 'pause' | 'resume'

export { defaultModel }

export const slashCommands: readonly SlashCommand[] = ['model', 'clear', 'pause', 'resume']

export const maxMentionFiles = 50

const triggerPattern = /(^|\s)([@/])([\w-]*)$/

/** The open `@` or `/` token ending at the caret; it starts a line or follows whitespace. */
export function detectTrigger(value: string, caret: number): Trigger | null {
  const match = triggerPattern.exec(value.slice(0, caret))
  if (!match) return null
  return {
    kind: match[2] === '@' ? 'mention' : 'command',
    start: match.index + match[1]!.length,
    end: caret,
    query: match[3]!,
  }
}

const matches = (text: string, query: string) => text.toLowerCase().includes(query.toLowerCase())

export function mentionItems(
  files: readonly string[],
  sessions: readonly { id: string; title: string }[],
  query: string,
): ComposerItem[] {
  const fileItems = files
    .filter((path) => matches(path, query))
    .map((path): ComposerItem => ({ id: `file:${path}`, label: path, mono: true, insert: `@${path}` }))
  const sessionItems = sessions
    .filter((session) => matches(session.title, query))
    .map(
      (session, index): ComposerItem => ({
        id: `session:${session.id}`,
        label: `Session · ${session.title}`,
        mono: false,
        insert: `@${session.title}`,
        ...(index === 0 && fileItems.length > 0 ? { separated: true } : {}),
      }),
    )
  return [...fileItems, ...sessionItems]
}

export function commandItems(query: string): ComposerItem[] {
  return slashCommands
    .filter((command) => command.startsWith(query.toLowerCase()))
    .map((command) => ({ id: `command:${command}`, label: `/${command}`, mono: true, insert: `/${command}` }))
}

export function modelItems(view: Pick<SettingsView, 'models' | 'model'> | undefined, current: string): ComposerItem[] {
  if (!view || view.models.length === 0) return []
  const option = (key: string, label: string): ComposerItem => ({ id: `model:${key}`, label, mono: true, insert: key, checked: key === current })
  return [
    ...(view.model ? [option(defaultModel, `Default · ${view.model}`)] : []),
    ...view.models.map(modelKey).map((key) => option(key, key)),
  ]
}

/** Replaces the trigger token with `insert` plus exactly one space; the caret lands after the space. */
export function insertReference(value: string, trigger: Trigger, insert: string): { value: string; caret: number } {
  const text = `${insert} `
  const after = value.slice(trigger.end).replace(/^ /, '')
  return { value: value.slice(0, trigger.start) + text + after, caret: trigger.start + text.length }
}

/** Removes the trigger token, so a command leaves the rest of the draft as it was. */
export function removeTrigger(value: string, trigger: Trigger): { value: string; caret: number } {
  const before = value.slice(0, trigger.start)
  const after = value.slice(trigger.end)
  const joined = /\s$/.test(before) || before === '' ? after.replace(/^ /, '') : after
  return { value: before + joined, caret: before.length }
}

export function moveIndex(current: number, delta: number, length: number): number {
  if (length === 0) return 0
  return (current + delta + length) % length
}

export type SendKey = { key: string; shiftKey: boolean; isComposing: boolean; keyCode: number }

/** Enter sends; Shift+Enter and any sign of IME composition keep their native behaviour. */
export function isSendKey(event: SendKey, composing: boolean): boolean {
  return event.key === 'Enter' && !event.shiftKey && !composing && !event.isComposing && event.keyCode !== 229
}

/** Tracks IME composition between compositionstart and compositionend for the send key. */
export function createSendGuard() {
  let composing = false
  return {
    compositionStart: () => {
      composing = true
    },
    compositionEnd: () => {
      composing = false
    },
    isComposing: (event: SendKey) => composing || event.isComposing || event.keyCode === 229,
    shouldSend: (event: SendKey) => isSendKey(event, composing),
  }
}

/** Appends dictated text to the draft with one separating space. */
export function appendTranscript(draft: string, transcript: string): string {
  const text = transcript.trim()
  if (!text) return draft
  return draft === '' || /\s$/.test(draft) ? draft + text : `${draft} ${text}`
}
