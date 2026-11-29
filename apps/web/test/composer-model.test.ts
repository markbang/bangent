import { defaultModel } from '@bangent/protocol'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import {
  appendTranscript,
  commandItems,
  createSendGuard,
  detectTrigger,
  insertReference,
  isSendKey,
  mentionItems,
  modelOptions,
  moveIndex,
  removeTrigger,
} from '../src/chat/composer-model'

const files = [
  'AGENTS.md',
  'apps/web/e2e/chat.e2e.ts',
  'apps/web/server/chat/fake-pi.ts',
  'apps/web/src/chat/chat-page.tsx',
  'docs/design/tokens.json',
]

const sessions = [
  { id: 'session-editor', title: 'Editor route' },
  { id: 'session-wire', title: 'Chat wire' },
]

const labels = (items: { label: string }[]) => items.map((item) => item.label)

describe('@ references', () => {
  test('list files then sessions, filtered case-insensitively', () => {
    expect(labels(mentionItems(['apps/web/src/chat/chat-page.tsx', 'docs/design/tokens.json'], sessions, ''))).toEqual([
      'apps/web/src/chat/chat-page.tsx',
      'docs/design/tokens.json',
      'Session · Editor route',
      'Session · Chat wire',
    ])
    expect(labels(mentionItems(files, sessions, 'CHAT'))).toEqual([
      'apps/web/e2e/chat.e2e.ts',
      'apps/web/server/chat/fake-pi.ts',
      'apps/web/src/chat/chat-page.tsx',
      'Session · Chat wire',
    ])
    expect(mentionItems(files, sessions, 'nothing-matches')).toEqual([])
  })

  test('files render mono; sessions insert @<title> unquoted', () => {
    const [file, session] = mentionItems(['packages/ui/src/combobox.tsx'], sessions.slice(0, 1), '')
    expect(file).toMatchObject({ mono: true, insert: '@packages/ui/src/combobox.tsx' })
    expect(session).toMatchObject({ mono: false, insert: '@Editor route' })
  })

  test('sessions are labelled "Session · <title>", searched by raw title, and start their own group after files', () => {
    const items = mentionItems(['docs/editor.md'], sessions, 'editor')
    expect(items.map(({ label, separated }) => ({ label, separated }))).toEqual([
      { label: 'docs/editor.md', separated: undefined },
      { label: 'Session · Editor route', separated: true },
    ])
    expect(mentionItems([], sessions, 'session')).toEqual([])
    const [onlySession] = mentionItems([], sessions, '')
    expect(onlySession?.label).toBe('Session · Editor route')
    expect(onlySession?.separated).toBeUndefined()
  })

  test('a token starts a line or follows whitespace, and its query is [\\w-]*', () => {
    expect(detectTrigger('@', 1)).toEqual({ kind: 'mention', start: 0, end: 1, query: '' })
    expect(detectTrigger('look at @app_web-2', 18)).toEqual({ kind: 'mention', start: 8, end: 18, query: 'app_web-2' })
    expect(detectTrigger('first\n@doc', 10)).toEqual({ kind: 'mention', start: 6, end: 10, query: 'doc' })
    expect(detectTrigger('mail me@example', 15)).toBeNull()
    expect(detectTrigger('word@', 5)).toBeNull()
    expect(detectTrigger('@done ', 6)).toBeNull()
    expect(detectTrigger('@foo/bar', 8)).toBeNull()
    expect(detectTrigger('@foo.ts', 7)).toBeNull()
    expect(detectTrigger('@foo/bar @ba', 12)).toEqual({ kind: 'mention', start: 9, end: 12, query: 'ba' })
    expect(detectTrigger('look @app later', 9)).toEqual({ kind: 'mention', start: 5, end: 9, query: 'app' })
  })

  test('insertion replaces the token with exactly one trailing space; the caret follows it', () => {
    const value = 'see @cha and more'
    const trigger = detectTrigger(value, 8)!
    const next = insertReference(value, trigger, '@apps/web/src/chat/chat-page.tsx')
    expect(next.value).toBe('see @apps/web/src/chat/chat-page.tsx and more')
    expect(next.value.slice(0, next.caret)).toBe('see @apps/web/src/chat/chat-page.tsx ')

    const end = insertReference('@ed', detectTrigger('@ed', 3)!, '@Editor route')
    expect(end).toEqual({ value: '@Editor route ', caret: 14 })
  })
})

describe('/ commands', () => {
  test('open at the draft start or after whitespace, never inside a word', () => {
    expect(detectTrigger('/', 1)).toEqual({ kind: 'command', start: 0, end: 1, query: '' })
    expect(detectTrigger('/mo', 3)).toEqual({ kind: 'command', start: 0, end: 3, query: 'mo' })
    expect(detectTrigger('a /model', 8)).toEqual({ kind: 'command', start: 2, end: 8, query: 'model' })
    expect(detectTrigger('/model now', 10)).toBeNull()
    expect(detectTrigger('src/app', 7)).toBeNull()
  })

  test('list every command and filter by prefix', () => {
    expect(labels(commandItems(''))).toEqual(['/model', '/clear', '/pause', '/resume'])
    expect(labels(commandItems('mo'))).toEqual(['/model'])
    expect(labels(commandItems('RE'))).toEqual(['/resume'])
    expect(commandItems('x')).toEqual([])
  })

  test('running a command removes only its token', () => {
    expect(removeTrigger('fix this /pa', detectTrigger('fix this /pa', 12)!)).toEqual({ value: 'fix this ', caret: 9 })
    expect(removeTrigger('/mo', detectTrigger('/mo', 3)!)).toEqual({ value: '', caret: 0 })
  })
})

test('model choices keep canonical IDs, distinguish providers and name the configured default', () => {
  const models = [{ provider: 'local', id: 'a/b' }, { provider: 'remote', id: 'a/b' }]
  const catalog = { models, model: 'local/a/b' }
  expect(modelOptions(catalog, 'Default')).toEqual({
    scope: undefined,
    choices: [
      { value: defaultModel, label: 'Default', detail: 'a/b · local' },
      { value: 'local/a/b', label: 'a/b', detail: 'local' }, { value: 'remote/a/b', label: 'a/b', detail: 'remote' },
    ],
  })
  const single = modelOptions({ models: models.slice(0, 1), model: 'local/a/b' }, '默认')
  expect(single.scope).toBe('local')
  expect(single.choices[0]).toEqual({ value: defaultModel, label: '默认', detail: 'a/b' })
  expect(modelOptions({ models: [], model: null }, 'Default').choices).toEqual([])
  const named = { models: [{ provider: 'local', id: 'a/b', name: 'Editor One', contextWindow: 96000 }], model: 'local/a/b' }
  expect(modelOptions(named, 'Default').choices[1]).toMatchObject({ value: 'local/a/b', label: 'Editor One', figure: { text: '96,000', description: 'Effective context: 96,000 tokens' } })
})

test('display names distinguish two routes with the same name from one provider', () => {
  const models = ['stable', 'staging'].map((id) => ({ provider: 'local', id, name: 'Editor' }))
  const rows = modelOptions({ model: null, models }, 'Default').choices
  expect(rows.map(({ label, detail, value }) => [label, detail, value])).toEqual([
    ['Editor', 'stable', 'local/stable'], ['Editor', 'staging', 'local/staging'],
  ])
})

test('selection wraps both ways', () => {
  expect(moveIndex(0, -1, 4)).toBe(3)
  expect(moveIndex(3, 1, 4)).toBe(0)
  expect(moveIndex(0, 1, 0)).toBe(0)
})

describe('send key guard', () => {
  const enter = { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 }

  test('compositionstart → Enter does not send → compositionend → Enter sends', () => {
    const guard = createSendGuard()
    guard.compositionStart()
    expect(guard.isComposing(enter)).toBe(true)
    expect(guard.shouldSend(enter)).toBe(false)
    guard.compositionEnd()
    expect(guard.isComposing(enter)).toBe(false)
    expect(guard.shouldSend(enter)).toBe(true)
  })

  test('Shift+Enter, native isComposing and keyCode 229 never send', () => {
    expect(isSendKey({ ...enter, shiftKey: true }, false)).toBe(false)
    expect(isSendKey({ ...enter, isComposing: true }, false)).toBe(false)
    expect(isSendKey({ ...enter, keyCode: 229 }, false)).toBe(false)
    expect(isSendKey({ ...enter, key: 'a' }, false)).toBe(false)
  })
})

test('dictated text appends with one separating space', () => {
  expect(appendTranscript('', ' hello ')).toBe('hello')
  expect(appendTranscript('note', 'more')).toBe('note more')
  expect(appendTranscript('note\n', 'more')).toBe('note\nmore')
  expect(appendTranscript('note', '  ')).toBe('note')
})

test('composerMax fits exactly six body lines with padding and the hairline', async () => {
  const tokens = await Bun.file(join(import.meta.dir, '..', '..', '..', 'docs', 'design', 'tokens.json')).json()
  const lines = 6 * tokens.type.body.size * tokens.type.body.lineHeight
  expect(tokens.size.composerMax).toBe(lines + 2 * tokens.space[1] + tokens.border.hairline)
})
