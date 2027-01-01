import { modelKey } from '@bangent/sdk';
import type { CatalogModel } from '@bangent/sdk';
import type { ComboboxOption } from '@bangent/ui'
import { translator } from '../i18n/translate'
import type { Locale, Translate } from '../i18n/translate'

export type Trigger = { kind: 'mention' | 'command'; start: number; end: number; query: string }

export type ComposerItem = { id: string; label: string; mono: boolean; insert: string; checked?: boolean; separated?: boolean }

/** Commands bangent runs itself, as the CLI's TUI does; every other `/` command is Pi's and goes to Pi as a prompt. */
export type BuiltinCommand = 'model' | 'thinking' | 'compact' | 'fork' | 'clone' | 'new'

export const builtinCommands: ReadonlyArray<BuiltinCommand> = ['model', 'thinking', 'compact', 'fork', 'clone', 'new']

export const maxMentionFiles = 50

/** Pi's status keys are opaque. Only move stand-alone startup acknowledgements into session details. */
export function composerStatuses(statuses: Readonly<Record<string, string>>) {
  const visible: Array<[string, string]> = []
  const extensions: Array<[string, string]> = []
  for (const entry of Object.entries(statuses)) {
    const startup = /^(?!(?:no|not) )(?:[\w@./-]+ )?(?:extension loaded[.!]?|扩展已加载[。！]?)$/i.test(entry[1].trim())
    if (startup) {extensions.push(entry)}
    else {visible.push(entry)}
  }
  return { visible, extensions }
}

const mentionPattern = /(^|\s)@([\p{L}\p{N}\p{M}_./-]*)$/u
const commandPattern = /^\/([\w:.-]*)$/

/** The open `@` token ending at the caret, after whitespace or at the start; or a `/` command, which only starts a draft. */
export function detectTrigger(value: string, caret: number): Trigger | null {
  const before = value.slice(0, caret)
  const command = commandPattern.exec(before)
  if (command) {return { kind: 'command', start: 0, end: caret, query: command[1] }}
  const mention = mentionPattern.exec(before)
  if (!mention) {return null}
  return { kind: 'mention', start: mention.index + mention[1].length, end: caret, query: mention[2] }
}

const matches = (text: string, query: string) => text.toLowerCase().includes(query.toLowerCase())

export const fileMention = (path: string) => `@${path}`

export function mentionItems(files: ReadonlyArray<string>, query: string): Array<ComposerItem> {
  return files.flatMap((path) => matches(path, query) ? [{ id: `file:${path}`, label: path, mono: true, insert: fileMention(path) }] : [])
}

/** bangent's own commands, then Pi's: its extensions' commands, prompt templates and skills. */
export function commandItems(piCommands: ReadonlyArray<string>, query: string): Array<ComposerItem> {
  const needle = query.toLowerCase()
  const items: Array<ComposerItem> = builtinCommands.flatMap((name) => name.startsWith(needle) ? [{ id: `builtin:${name}`, label: `/${name}`, mono: true, insert: `/${name}` }] : [])
  let separated = items.length > 0
  for (const name of piCommands) {
    if (builtinCommands.some((command) => command === name) || !name.toLowerCase().includes(needle)) {continue}
    items.push({ id: `pi:${name}`, label: `/${name}`, mono: true, insert: `/${name}`, ...(separated && { separated }) })
    separated = false
  }
  return items
}

export const modelOptionLabel = (option: ComboboxOption) => option.detail ? `${option.label} · ${option.detail}` : option.label

function displayModelName({ id, name }: CatalogModel): string {
  if (name && name !== id) {return name}
  if (!/^[a-z]+(?:-[a-z\d.]+)+$/.test(id)) {return id}
  // Keep numeric runs such as a date or version intact, and never rewrite a namespaced ID.
  const words = id.split(/(?<=[a-z])-|-(?=[a-z])/)
  return words.map((word) => word === 'gpt' ? 'GPT' : word === 'deepseek' ? 'DeepSeek' : word[0].toUpperCase() + word.slice(1)).join(' ')
}

/** Pi's models as picker options: a readable name, the provider when there is more than one, and each context window. */
export function modelOptions(catalog: ReadonlyArray<CatalogModel>, t: Translate = translator('en'), locale: Locale = 'en') {
  const models = catalog.map((model) => ({ ...model, label: displayModelName(model) }))
  const first = models[0]?.provider
  const scope = models.every(({ provider }) => provider === first) ? models[0]?.providerName ?? first : undefined
  const seen = new Set<string>()
  const collisions = new Set<string>()
  for (const { provider, label } of models) {
    const key = `${provider}/${label}`
    if (seen.has(key)) {collisions.add(key)}
    seen.add(key)
  }
  const numbers = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US')
  const hasWindows = models.some(({ contextWindow }) => contextWindow !== undefined && contextWindow > 0)
  const choices: Array<ComboboxOption> = models.map((model) => {
    const count = model.contextWindow ? numbers.format(model.contextWindow) : undefined
    const detail = [!scope && (model.providerName ?? model.provider), collisions.has(`${model.provider}/${model.label}`) && model.id].filter(Boolean).join(' · ')
    return {
      value: modelKey(model), label: model.label, detail: detail || undefined,
      ...(hasWindows && { figure: {
        text: count ?? '—',
        description: count ? t('model.effectiveContext', { tokens: count }) : t('model.contextNotReported'),
      } }),
    }
  })
  return { choices, scope }
}

export function choiceItems(kind: string, values: ReadonlyArray<string>, current: string | undefined): Array<ComposerItem> {
  return values.map((value) => ({ id: `${kind}:${value}`, label: value, mono: true, insert: value, checked: value === current }))
}

/** A `!` draft is a command for the project's shell; `!!` keeps its output out of the model's context, as in the CLI. */
export function shellCommand(draft: string): { command: string; excludeFromContext: boolean } | undefined {
  const trimmed = draft.trim()
  if (!trimmed.startsWith('!')) {return undefined}
  const excludeFromContext = trimmed.startsWith('!!')
  const command = trimmed.slice(excludeFromContext ? 2 : 1).trim()
  return command ? { command, excludeFromContext } : undefined
}

/** Replaces the trigger token with `insert` plus exactly one space; the caret lands after the space. */
export function insertReference(value: string, trigger: Trigger, insert: string) {
  const text = `${insert} `
  const after = value.slice(trigger.end).replace(/^ /, '')
  return { value: value.slice(0, trigger.start) + text + after, caret: trigger.start + text.length }
}

/** Removes the trigger token, so a command leaves the rest of the draft as it was. */
export function removeTrigger(value: string, trigger: Trigger) {
  const before = value.slice(0, trigger.start)
  const after = value.slice(trigger.end)
  const joined = /\s$/.test(before) || before === '' ? after.replace(/^ /, '') : after
  return { value: before + joined, caret: before.length }
}

export function moveIndex(current: number, delta: number, length: number): number {
  if (length === 0) {return 0}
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
