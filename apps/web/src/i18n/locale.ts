import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { translator } from './translate'
import type { Locale, Translate } from './translate'

export type LocalePreference = 'system' | Locale

export function isLocalePreference(value: string | null | undefined): value is LocalePreference {
  return value === 'system' || value === 'en' || value === 'zh'
}

export type LocaleState = { readonly preference: LocalePreference; readonly locale: Locale }

export const localeCookieName = 'bangent_locale'
const storageKey = 'bangent.locale'
const cookieMaxAgeSeconds = 31_536_000
const listeners = new Set<() => void>()

const canonicalStates: Record<`${LocalePreference}:${Locale}`, LocaleState> = {
  'system:en': Object.freeze({ preference: 'system', locale: 'en' }),
  'system:zh': Object.freeze({ preference: 'system', locale: 'zh' }),
  'en:en': Object.freeze({ preference: 'en', locale: 'en' }),
  'en:zh': Object.freeze({ preference: 'en', locale: 'en' }),
  'zh:en': Object.freeze({ preference: 'zh', locale: 'zh' }),
  'zh:zh': Object.freeze({ preference: 'zh', locale: 'zh' }),
}

export const defaultLocaleState: LocaleState = canonicalStates['system:en']

export function canonicalLocaleState(preference: LocalePreference, locale: Locale): LocaleState {
  return canonicalStates[`${preference}:${locale}`]
}

const LocaleContext = createContext<LocaleState>(defaultLocaleState)

let state: LocaleState | undefined
let listening = false

/** Chinese when the browser asks for it, English otherwise. */
export function localeFromLanguages(languages: ReadonlyArray<string>): Locale {
  for (const raw of languages) {
    const language = raw.toLowerCase()
    if (language === 'zh' || language.startsWith('zh-') || language.startsWith('zh_')) {return 'zh'}
  }
  return 'en'
}

export function parseAcceptLanguage(header: string | undefined): Array<string> {
  if (!header) {return []}
  const entries: Array<{ tag: string; q: number; index: number }> = []
  for (const [index, part] of header.split(',').entries()) {
    const segments = part.trim().split(';')
    const tag = segments[0]?.trim()
    if (!tag || tag === '*') {continue}
    let q = 1
    for (const param of segments.slice(1)) {
      const [key, value] = param.split('=')
      if (key?.trim().toLowerCase() === 'q' && value !== undefined) {
        const parsed = Number.parseFloat(value.trim())
        q = Number.isFinite(parsed) ? parsed : 0
      }
    }
    if (q > 0) {entries.push({ tag, q, index })}
  }
  entries.sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index))
  return entries.map((entry) => entry.tag)
}

export function resolveServerLocale(cookieValue: string | undefined, acceptLanguage: string | undefined): LocaleState {
  if (cookieValue === 'en' || cookieValue === 'zh') {
    return canonicalLocaleState(cookieValue, cookieValue)
  }
  const locale = localeFromLanguages(parseAcceptLanguage(acceptLanguage))
  return canonicalLocaleState('system', locale)
}

export function resolveLocale(preference: LocalePreference): Locale {
  if (preference !== 'system') {return preference}
  if (typeof navigator === 'undefined') {return 'en'}
  return localeFromLanguages(navigator.languages?.length ? navigator.languages : [navigator.language])
}

function readLocaleCookie(): Locale | undefined {
  if (typeof document === 'undefined') {return undefined}
  for (const part of document.cookie.split(';')) {
    const at = part.indexOf('=')
    if (at !== -1 && part.slice(0, at).trim() === localeCookieName) {
      const value = decodeURIComponent(part.slice(at + 1).trim())
      if (value === 'en' || value === 'zh') {return value}
    }
  }
  return undefined
}

function writeLocaleCookie(preference: LocalePreference) {
  if (typeof document === 'undefined') {return}
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : ''
  if (preference === 'system') {
    document.cookie = `${localeCookieName}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
    return
  }
  document.cookie = `${localeCookieName}=${preference}; Path=/; Max-Age=${cookieMaxAgeSeconds}; SameSite=Lax${secure}`
}

function readStoredPreference(): LocalePreference | undefined {
  if (typeof localStorage === 'undefined') {return undefined}
  try {
    const value = localStorage.getItem(storageKey)
    return isLocalePreference(value) ? value : undefined
  } catch {
    return undefined
  }
}

function storedPreference(): LocalePreference {
  return readStoredPreference() ?? readLocaleCookie() ?? 'system'
}

function documentLanguage(locale: Locale): string {
  return locale === 'zh' ? 'zh-CN' : 'en'
}

function syncDocument(locale: Locale) {
  if (typeof document !== 'undefined') {document.documentElement.lang = documentLanguage(locale)}
}

function readClientState(): LocaleState {
  const preference = storedPreference()
  return canonicalLocaleState(preference, resolveLocale(preference))
}

function refresh(): LocaleState {
  const next = readClientState()
  if (next !== state) {
    state = next
    syncDocument(next.locale)
  }
  return next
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
  if (event.key === storageKey || event.key === null) {
    const stored = readStoredPreference()
    if (stored !== undefined) {writeLocaleCookie(stored)}
    notify()
  }
}

/** Storage and the browser's languages are read when they can change, not on every render. */
function snapshot(): LocaleState {
  if (typeof window === 'undefined') {return defaultLocaleState}
  state ??= readClientState()
  return state
}

export function LocaleProvider({ initial, children }: { initial: LocaleState; children: ReactNode }) {
  const server = canonicalLocaleState(initial.preference, initial.locale)
  useEffect(() => {
    // Migrate existing localStorage-only preferences into the cookie so subsequent SSR loads match on the first frame.
    const stored = readStoredPreference()
    if (stored !== undefined) {
      const currentCookie = readLocaleCookie()
      if ((stored === 'system' && currentCookie !== undefined) || (stored !== 'system' && currentCookie !== stored)) {
        writeLocaleCookie(stored)
      }
    }
    const next = refresh()
    syncDocument(next.locale)
  }, [])
  return createElement(LocaleContext, { value: server }, children)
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
  writeLocaleCookie(preference)
  state = canonicalLocaleState(preference, resolveLocale(preference))
  syncDocument(state.locale)
  for (const listener of listeners) {listener()}
}

export type I18n = LocaleState & { t: Translate; setPreference: (preference: LocalePreference) => void }

export function useI18n(): I18n {
  const initial = useContext(LocaleContext)
  const getServerSnapshot = useCallback(() => initial, [initial])
  const current = useSyncExternalStore(subscribe, snapshot, getServerSnapshot)
  const t = useMemo(() => translator(current.locale), [current.locale])
  return { ...current, t, setPreference: setLocalePreference }
}
