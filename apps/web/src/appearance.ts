export type Theme = 'light' | 'dark'
export type ThemePreference = 'system' | Theme

export function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}

const key = 'bangent:appearance'
const change = 'bangent:appearance-change'
const system = () => window.matchMedia('(prefers-color-scheme: dark)')
const systemTheme = (): Theme => system().matches ? 'dark' : 'light'

// Runs before CSS paints; `system` leaves the document to prefers-color-scheme.
export const restoreThemeScript = `try{const t=localStorage.getItem('${key}');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch{}`

let preference: ThemePreference | undefined

function stored(): ThemePreference {
  try {
    const value = localStorage.getItem(key)
    return isThemePreference(value) ? value : 'system'
  } catch {
    return 'system'
  }
}

function apply(value: ThemePreference) {
  if (value === 'system') {delete document.documentElement.dataset.theme}
  else {document.documentElement.dataset.theme = value}
}

function announce() {
  window.dispatchEvent(new Event(change))
}

export function themePreference(): ThemePreference {
  preference ??= stored()
  return preference
}

export function setThemePreference(value: ThemePreference) {
  preference = value
  apply(value)
  try {
    localStorage.setItem(key, value)
  } catch {
    // A browser that refuses storage still gets the choice for this page.
  }
  announce()
}

export function syncThemeTabs() {
  const controller = new AbortController()
  window.addEventListener('storage', (event) => {
    if (event.storageArea !== localStorage || (event.key !== key && event.key !== null)) {return}
    preference = stored()
    apply(preference)
    announce()
  }, { signal: controller.signal })
  return () => controller.abort()
}

export function subscribeTheme(notify: () => void) {
  const media = system()
  const observer = new MutationObserver(notify)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  const onChange = () => notify()
  window.addEventListener(change, onChange)
  media.addEventListener('change', notify)
  return () => {
    observer.disconnect()
    window.removeEventListener(change, onChange)
    media.removeEventListener('change', notify)
  }
}

export function currentTheme(): Theme {
  const value = document.documentElement.dataset.theme
  return value === 'dark' || value === 'light' ? value : systemTheme()
}

export function toggleTheme() {
  const next = currentTheme() === 'light' ? 'dark' : 'light'
  setThemePreference(next === systemTheme() ? 'system' : next)
}
