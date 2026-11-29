import type { ModelRef } from '@bangent/sdk'

export type Trigger = { kind: 'mention' | 'command'; start: number; end: number; query: string }

export type ComposerItem = { id: string; label: string; mono: boolean; insert: string; checked?: boolean; separated?: boolean }

/** Commands bangent runs itself, as the CLI's TUI does; every other `/` command is Pi's and goes to Pi as a prompt. */
export type BuiltinCommand = 'model' | 'thinking' | 'compact' | 'fork' | 'clone' | 'new'

export const builtinCommands: readonly BuiltinCommand[] = ['model', 'thinking', 'compact', 'fork', 'clone', 'new']

export const maxMentionFiles = 50

const mentionPattern = /(^|\s)@([\w./-]*)$/
const commandPattern = /^\/([\w:.-]*)$/

/** The open `@` token ending at the caret, after whitespace or at the start; or a `/` command, which only starts a draft. */
export function detectTrigger(value: string, caret: number): Trigger | null {
  const before = value.slice(0, caret)
  const command = commandPattern.exec(before)
  if (command) return { kind: 'command', start: 0, end: caret, query: command[1]! }
  const mention = mentionPattern.exec(before)
  if (!mention) return null
  return { kind: 'mention', start: mention.index + mention[1]!.length, end: caret, query: mention[2]! }
}

const matches = (text: string, query: string) => text.toLowerCase().includes(query.toLowerCase())

export function mentionItems(files: readonly string[], query: string): ComposerItem[] {
  return files.filter((path) => matches(path, query)).map((path) => ({ id: `file:${path}`, label: path, mono: true, insert: `@${path}` }))
}

/** bangent's own commands, then Pi's: its extensions' commands, prompt templates and skills. */
export function commandItems(piCommands: readonly string[], query: string): ComposerItem[] {
  const needle = query.toLowerCase()
  const own = builtinCommands.filter((name) => name.startsWith(needle)).map((name): ComposerItem => ({ id: `builtin:${name}`, label: `/${name}`, mono: true, insert: `/${name}` }))
  const pi = piCommands
    .filter((name) => !(builtinCommands as readonly string[]).includes(name) && name.toLowerCase().includes(needle))
    .map((name, index): ComposerItem => ({ id: `pi:${name}`, label: `/${name}`, mono: true, insert: `/${name}`, ...(index === 0 && own.length > 0 && { separated: true }) }))
  return [...own, ...pi]
}

export const modelName = (model: ModelRef) => `${model.provider}/${model.id}`

export function modelItems(models: readonly ModelRef[], current: ModelRef | undefined): ComposerItem[] {
  return models.map((model) => ({
    id: `model:${modelName(model)}`,
    label: modelName(model),
    mono: true,
    insert: modelName(model),
    checked: current !== undefined && model.provider === current.provider && model.id === current.id,
  }))
}

export function choiceItems(kind: string, values: readonly string[], current: string | undefined): ComposerItem[] {
  return values.map((value) => ({ id: `${kind}:${value}`, label: value, mono: true, insert: value, checked: value === current }))
}

/** A `!` draft is a command for the project's shell; `!!` keeps its output out of the model's context, as in the CLI. */
export function shellCommand(draft: string): { command: string; excludeFromContext: boolean } | undefined {
  const trimmed = draft.trim()
  if (!trimmed.startsWith('!')) return undefined
  const excludeFromContext = trimmed.startsWith('!!')
  const command = trimmed.slice(excludeFromContext ? 2 : 1).trim()
  return command ? { command, excludeFromContext } : undefined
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
