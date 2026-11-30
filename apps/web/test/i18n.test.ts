import { describe, expect, test } from 'bun:test'
import { isLocalePreference, localeFromLanguages } from '../src/i18n/locale'
import { translate } from '../src/i18n/translate'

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
    expect(translate('zh', 'nav.showMore', { count: 3 })).toBe('再显示 3 个')
  })
})
