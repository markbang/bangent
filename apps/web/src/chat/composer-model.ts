export type Trigger = { kind: 'mention' | 'command'; start: number; end: number; query: string }

export type ComposerItem = { id: string; label: string; mono: boolean; insert: string; checked?: boolean }

export type SlashCommand = 'model' | 'clear' | 'pause' | 'resume'

export type Model = { id: string; label: string }

export const models: readonly Model[] = [
  { id: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5' },
  { id: 'gpt-5.1', label: 'GPT-5.1' },
  { id: 'deepseek-v3.2', label: 'DeepSeek V3.2' },
]

export const defaultModel = models[0]!.id

export const slashCommands: readonly SlashCommand[] = ['model', 'clear', 'pause', 'resume']

/** Fake workspace listing until the sandbox file tree is wired. */
export const workspaceFiles: readonly string[] = [
  'AGENTS.md',
  'README.md',
  'apps/web/e2e/chat.e2e.ts',
  'apps/web/server/app.ts',
  'apps/web/server/chat/fake-pi.ts',
  'apps/web/server/chat/map-pi-event.ts',
  'apps/web/src/chat/chat-page.tsx',
  'apps/web/src/chat/composer.tsx',
  'apps/web/src/chat/message-list.tsx',
  'apps/web/src/routes/index.tsx',
  'docs/decisions/0001-stack.md',
  'docs/design/tokens.json',
  'packages/ui/src/combobox.tsx',
  'packages/ui/src/composer-menu.tsx',
  'packages/ui/src/tokens.stylex.ts',
]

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
  return [
    ...files.filter((path) => matches(path, query)).map((path) => ({ id: `file:${path}`, label: path, mono: true, insert: `@${path}` })),
    ...sessions
      .filter((session) => matches(session.title, query))
      .map((session) => ({ id: `session:${session.id}`, label: session.title, mono: false, insert: `@${session.title}` })),
  ]
}

export function commandItems(query: string): ComposerItem[] {
  return slashCommands
    .filter((command) => command.startsWith(query.toLowerCase()))
    .map((command) => ({ id: `command:${command}`, label: `/${command}`, mono: true, insert: `/${command}` }))
}

export function modelItems(current: string): ComposerItem[] {
  return models.map((model) => ({
    id: `model:${model.id}`,
    label: model.label,
    mono: false,
    insert: model.id,
    checked: model.id === current,
  }))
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
