import { useMemo, useSyncExternalStore } from 'react'
import { translator } from './translate'
import type { Locale, Translate } from './translate'

export type LocalePreference = 'system' | Locale

export function isLocalePreference(value: string | null): value is LocalePreference {
  return value === 'system' || value === 'en' || value === 'zh'
}

type LocaleState = { preference: LocalePreference; locale: Locale }

const storageKey = 'bangent.locale'
const listeners = new Set<() => void>()

let state: LocaleState = { preference: 'system', locale: 'en' }
let listening = false
let queued = false

/** Chinese when the browser asks for it, English otherwise. */
export function localeFromLanguages(languages: ReadonlyArray<string>): Locale {
  for (const raw of languages) {
    const language = raw.toLowerCase()
    if (language === 'zh' || language.startsWith('zh-') || language.startsWith('zh_')) {return 'zh'}
  }
  return 'en'
}

export function resolveLocale(preference: LocalePreference): Locale {
  if (preference !== 'system') {return preference}
  if (typeof navigator === 'undefined') {return 'en'}
  return localeFromLanguages(navigator.languages?.length ? navigator.languages : [navigator.language])
}

function storedPreference(): LocalePreference {
  try {
    const value = localStorage.getItem(storageKey)
    return isLocalePreference(value) ? value : 'system'
  } catch {
    return 'system'
  }
}

function documentLanguage(locale: Locale): string {
  return locale === 'zh' ? 'zh-CN' : 'en'
}

function syncDocument(locale: Locale) {
  if (typeof document !== 'undefined') {document.documentElement.lang = documentLanguage(locale)}
}

function refresh(): LocaleState {
  const preference = storedPreference()
  const locale = resolveLocale(preference)
  if (preference !== state.preference || locale !== state.locale) {
    state = { preference, locale }
    syncDocument(locale)
  }
  return state
}

function notify() {
  refresh()
  for (const listener of listeners) {listener()}
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!listening && typeof window !== 'undefined') {
    listening = true
    window.addEventListener('storage', onStorage)
    window.addEventListener('languagechange', notify)
  }
  if (!queued) {
    queued = true
    queueMicrotask(() => {
      queued = false
      notify()
    })
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && listening && typeof window !== 'undefined') {
      listening = false
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('languagechange', notify)
    }
  }
}

function onStorage(event: StorageEvent) {
  if (event.key === storageKey) {notify()}
}

/** Storage and the browser's languages are read when they can change, not on every render. */
function snapshot(): LocaleState {
  return state
}

function serverSnapshot(): LocaleState {
  return state
}

export function localePreference(): LocalePreference {
  return refresh().preference
}

export function setLocalePreference(preference: LocalePreference) {
  try {
    localStorage.setItem(storageKey, preference)
  } catch {
    // A browser that refuses storage still gets the choice for this page.
  }
  state = { preference, locale: resolveLocale(preference) }
  syncDocument(state.locale)
  for (const listener of listeners) {listener()}
}

export type I18n = LocaleState & { t: Translate; setPreference: (preference: LocalePreference) => void }

export function useI18n(): I18n {
  const current = useSyncExternalStore(subscribe, snapshot, serverSnapshot)
  const t = useMemo(() => translator(current.locale), [current.locale])
  return { ...current, t, setPreference: setLocalePreference }
}
