import { messages } from './messages'
import type { MessageKey } from './messages'

export type Locale = 'en' | 'zh'

export type TranslationValues = Record<string, string | number>

export type Translate = (key: MessageKey, values?: TranslationValues) => string

export function translate(locale: Locale, key: MessageKey, values?: TranslationValues): string {
  const template: string = messages[locale][key] ?? messages.en[key]
  if (!values) {return template}
  return template.replaceAll(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name]
    return value === undefined ? match : String(value)
  })
}

const translators = new Map<Locale, Translate>()

export function translator(locale: Locale): Translate {
  const cached = translators.get(locale)
  if (cached) {return cached}
  const created: Translate = (key, values) => translate(locale, key, values)
  translators.set(locale, created)
  return created
}
