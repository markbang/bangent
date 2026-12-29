import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import {
  choiceItems,
  commandItems,
  composerStatuses,
  createSendGuard,
  detectTrigger,
  insertReference,
  isSendKey,
  mentionItems,
  modelOptions,
  moveIndex,
  removeTrigger,
  shellCommand,
} from '../src/chat/composer-model'

const files = ['AGENTS.md', 'apps/web/e2e/chat.e2e.ts', 'apps/web/src/chat/chat-page.tsx', 'docs/design/tokens.json']

const labels = (items: Array<{ label: string }>) => items.map((item) => item.label)

test('only bare extension startup messages move out of the composer, not work, warnings or subsequent updates', () => {
  const work = {
    ask: '2 approvals pending',
    review: 'review extension loaded · 3 files to check',
    build: 'Build failed\nask extension loaded',
    notice: 'No extension loaded',
    order: '订单扩展已加载 6 项',
    file: 'Report loaded',
  }
  expect(composerStatuses({ ...work, boot: 'ask extension loaded', notes: 'notes-v2 extension loaded.', media: '扩展已加载' })).toEqual({
    visible: Object.entries(work),
    extensions: [['boot', 'ask extension loaded'], ['notes', 'notes-v2 extension loaded.'], ['media', '扩展已加载']],
  })
  expect(composerStatuses({ boot: 'Waiting for approval' }).visible).toEqual([['boot', 'Waiting for approval']])
})

describe('@ references', () => {
  test('list the project files that match, case-insensitively, in mono', () => {
    expect(labels(mentionItems(files, 'CHAT'))).toEqual(['apps/web/e2e/chat.e2e.ts', 'apps/web/src/chat/chat-page.tsx'])
    expect(mentionItems(files, 'nothing-matches')).toEqual([])
    expect(mentionItems(['packages/ui/src/combobox.tsx'], '')[0]).toMatchObject({ mono: true, insert: '@packages/ui/src/combobox.tsx' })
  })

  test('a token starts a line or follows whitespace, and its query may be a path', () => {
    expect(detectTrigger('@', 1)).toEqual({ kind: 'mention', start: 0, end: 1, query: '' })
    expect(detectTrigger('look at @app_web-2', 18)).toEqual({ kind: 'mention', start: 8, end: 18, query: 'app_web-2' })
    expect(detectTrigger('first\n@doc', 10)).toEqual({ kind: 'mention', start: 6, end: 10, query: 'doc' })
    expect(detectTrigger('@foo/bar.ts', 11)).toEqual({ kind: 'mention', start: 0, end: 11, query: 'foo/bar.ts' })
    expect(detectTrigger('@北区/交付/周报', 9)).toEqual({ kind: 'mention', start: 0, end: 9, query: '北区/交付/周报' })
    expect(detectTrigger('mail me@example', 15)).toBeNull()
    expect(detectTrigger('word@', 5)).toBeNull()
    expect(detectTrigger('@done ', 6)).toBeNull()
    expect(detectTrigger('look @app later', 9)).toEqual({ kind: 'mention', start: 5, end: 9, query: 'app' })
  })

  test('insertion replaces the token with exactly one trailing space; the caret follows it', () => {
    const value = 'see @cha and more'
    const trigger = detectTrigger(value, 8)!
    const next = insertReference(value, trigger, '@apps/web/src/chat/chat-page.tsx')
    expect(next.value).toBe('see @apps/web/src/chat/chat-page.tsx and more')
    expect(next.value.slice(0, next.caret)).toBe('see @apps/web/src/chat/chat-page.tsx ')
  })
})

describe('/ commands', () => {
  test('open only at the start of the draft, as Pi expands them only there', () => {
    expect(detectTrigger('/', 1)).toEqual({ kind: 'command', start: 0, end: 1, query: '' })
    expect(detectTrigger('/skill:re', 9)).toEqual({ kind: 'command', start: 0, end: 9, query: 'skill:re' })
    expect(detectTrigger('a /model', 8)).toBeNull()
    expect(detectTrigger('/model now', 10)).toBeNull()
    expect(detectTrigger('src/app', 7)).toBeNull()
  })

  test("bangent's own commands come first, then Pi's, which never shadow them", () => {
    const pi = ['review', 'skill:release', 'model']
    expect(labels(commandItems(pi, ''))).toEqual(['/model', '/thinking', '/compact', '/fork', '/clone', '/new', '/review', '/skill:release'])
    expect(commandItems(pi, '').find((item) => item.label === '/review')?.separated).toBe(true)
    expect(labels(commandItems(pi, 're'))).toEqual(['/review', '/skill:release'])
    expect(labels(commandItems(pi, 'co'))).toEqual(['/compact'])
    expect(commandItems(pi, 'xyz')).toEqual([])
  })

  test('running a command removes only its token', () => {
    expect(removeTrigger('/mo', detectTrigger('/mo', 3)!)).toEqual({ value: '', caret: 0 })
  })
})

test("model choices keep Pi's provider/id, name the provider only when there is more than one, and show context windows", () => {
  const models = [{ provider: 'local', id: 'a/b' }, { provider: 'remote', id: 'a/b' }]
  expect(modelOptions(models)).toEqual({
    scope: undefined,
    choices: [{ value: 'local/a/b', label: 'a/b', detail: 'local' }, { value: 'remote/a/b', label: 'a/b', detail: 'remote' }],
  })
  expect(modelOptions(models.slice(0, 1))).toEqual({ scope: 'local', choices: [{ value: 'local/a/b', label: 'a/b', detail: undefined }] })
  expect(modelOptions([]).choices).toEqual([])
  const named = [{ provider: 'local', id: 'a/b', name: 'Editor One', contextWindow: 96_000 }]
  expect(modelOptions(named).choices[0]).toMatchObject({ value: 'local/a/b', label: 'Editor One', figure: { text: '96,000', description: 'Effective context: 96,000 tokens' } })
})

test('display names distinguish two routes with the same name from one provider', () => {
  const models = ['stable', 'staging'].map((id) => ({ provider: 'local', id, name: 'Editor' }))
  expect(modelOptions(models).choices.map(({ label, detail, value }) => [label, detail, value])).toEqual([
    ['Editor', 'stable', 'local/stable'], ['Editor', 'staging', 'local/staging'],
  ])
})

test('thinking levels check the current one', () => {
  expect(choiceItems('thinking', ['off', 'low', 'high'], 'low').map((item) => item.checked)).toEqual([false, true, false])
})

test('a `!` draft is a shell command; `!!` keeps its output out of the context', () => {
  expect(shellCommand('!ls -la')).toEqual({ command: 'ls -la', excludeFromContext: false })
  expect(shellCommand('  !! git status ')).toEqual({ command: 'git status', excludeFromContext: true })
  expect(shellCommand('!')).toBeUndefined()
  expect(shellCommand('say !hi')).toBeUndefined()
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

test('composerMax fits exactly six body lines with padding and the hairline', async () => {
  const tokens = await Bun.file(join(import.meta.dir, '..', '..', '..', 'docs', 'design', 'tokens.json')).json()
  const lines = 6 * tokens.type.body.size * tokens.type.body.lineHeight
  expect(tokens.size.composerMax).toBe(lines + 2 * tokens.space[1] + tokens.border.hairline)
})
