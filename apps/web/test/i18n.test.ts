import { describe, expect, test } from 'bun:test'
import { isLocalePreference, localeFromLanguages } from '../src/i18n/locale'
import { messages } from '../src/i18n/messages'
import { translate } from '../src/i18n/translate'

function placeholders(template: string): Array<string> {
  return Array.from(template.matchAll(/\{(\w+)\}/g), (match) => match[1]).sort()
}

describe('locale', () => {
  test('follows the first Chinese language the browser asks for', () => {
    expect(localeFromLanguages(['zh-CN', 'en-US'])).toBe('zh')
    expect(localeFromLanguages(['en-US', 'zh-Hant'])).toBe('zh')
    expect(localeFromLanguages(['fr-FR'])).toBe('en')
  })

  test('only accepts the preferences the selector offers', () => {
    expect(isLocalePreference('system')).toBe(true)
    expect(isLocalePreference('zh')).toBe(true)
    expect(isLocalePreference('fr')).toBe(false)
    expect(isLocalePreference(null)).toBe(false)
  })
})

describe('translation', () => {
  test('switches the interface copy', () => {
    expect(translate('en', 'compose.send')).toBe('Send')
    expect(translate('zh', 'compose.send')).toBe('发送')
  })

  test('fills named values', () => {
    expect(translate('zh', 'nav.archived', { count: 3 })).toBe('已归档（3）')
  })

  test('en and zh catalogs have identical keys, non-empty strings, and matching placeholders', () => {
    const enEntries = Object.entries(messages.en)
    const zhMap = new Map(Object.entries(messages.zh))
    expect(Array.from(zhMap.keys()).sort()).toEqual(enEntries.map(([key]) => key).sort())

    for (const [key, enText] of enEntries) {
      const zhText = zhMap.get(key) ?? ''
      expect(enText.trim().length, `empty en copy for ${key}`).toBeGreaterThan(0)
      expect(zhText.trim().length, `empty zh copy for ${key}`).toBeGreaterThan(0)
      expect(placeholders(zhText), `placeholder mismatch for ${key}`).toEqual(placeholders(enText))
    }
  })

  test('reading flow controls provide complete bilingual copy', () => {
    expect(translate('en', 'transcript.jumpToLatest')).toBe('Jump to latest')
    expect(translate('zh', 'transcript.jumpToLatest')).toBe('回到底部')
    expect(translate('en', 'transcript.jumpToLatestLive')).toContain('Generating')
    expect(translate('zh', 'transcript.jumpToLatestLive')).toContain('正在生成')
    expect(translate('en', 'transcript.copyCode')).toBe('Copy code')
    expect(translate('zh', 'transcript.copyCode')).toBe('复制代码')
    expect(translate('en', 'transcript.expandDiff', { count: 14 })).toBe('Show 14 more lines')
    expect(translate('zh', 'transcript.expandDiff', { count: 14 })).toBe('展开剩余 14 行')
    expect(translate('en', 'transcript.collapseDiff')).toBe('Show less')
    expect(translate('zh', 'transcript.collapseDiff')).toBe('收起')
  })

  test('diagnostics and archived restore controls provide complete bilingual copy', () => {
    expect(translate('en', 'diagnostics.title')).toBe('System connectivity')
    expect(translate('zh', 'diagnostics.title')).toBe('系统连通性')
    expect(translate('en', 'diagnostics.run')).toBe('Check connectivity')
    expect(translate('zh', 'diagnostics.run')).toBe('一键体检')
    expect(translate('en', 'session.archivedBanner')).toBe('Archived session')
    expect(translate('zh', 'session.archivedBanner')).toBe('此对话已归档')
    expect(translate('en', 'nav.restoreSessionNamed', { title: 'Demo' })).toBe('Restore Demo')
    expect(translate('zh', 'nav.restoreSessionNamed', { title: 'Demo' })).toBe('恢复对话 Demo')
    expect(translate('en', 'nav.downloadMarkdown')).toBe('Download Markdown')
    expect(translate('zh', 'nav.downloadMarkdown')).toBe('下载 Markdown')
    expect(translate('en', 'nav.copyMarkdown')).toBe('Copy Markdown')
    expect(translate('zh', 'nav.copyMarkdown')).toBe('复制 Markdown')
    expect(translate('en', 'export.copied')).toBe('Copied Markdown')
    expect(translate('zh', 'export.copied')).toBe('已复制 Markdown')
    expect(translate('en', 'search.open')).toBe('Search conversation')
    expect(translate('zh', 'search.open')).toBe('搜索对话内容')
    expect(translate('en', 'search.placeholder')).toBe('Find in conversation')
    expect(translate('zh', 'search.placeholder')).toBe('在对话中查找')
    expect(translate('en', 'search.previous')).toBe('Previous match')
    expect(translate('zh', 'search.previous')).toBe('上一处匹配')
    expect(translate('en', 'search.next')).toBe('Next match')
    expect(translate('zh', 'search.next')).toBe('下一处匹配')
  })
})
