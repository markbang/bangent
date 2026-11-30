export type Theme = 'light' | 'dark'

const key = 'bangent:appearance'
const system = () => window.matchMedia('(prefers-color-scheme: dark)')
const systemTheme = (): Theme => system().matches ? 'dark' : 'light'

// Runs before CSS paints; the system palette needs no script or stored preference.
export const restoreThemeScript = `try{const t=localStorage.getItem('${key}');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch{}`

function apply(value: string | null) {
  if (value === 'light' || value === 'dark') {document.documentElement.dataset.theme = value}
  else {delete document.documentElement.dataset.theme}
}

export function syncThemeTabs() {
  const controller = new AbortController()
  window.addEventListener('storage', (event) => {
    if (event.storageArea === localStorage && (event.key === key || event.key === null)) {apply(localStorage.getItem(key))}
  }, { signal: controller.signal })
  return () => controller.abort()
}

export function subscribeTheme(notify: () => void) {
  const media = system()
  const observer = new MutationObserver(notify)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  media.addEventListener('change', notify)
  return () => {
    observer.disconnect()
    media.removeEventListener('change', notify)
  }
}

export function currentTheme(): Theme {
  const value = document.documentElement.dataset.theme
  return value === 'dark' || value === 'light' ? value : systemTheme()
}

export function toggleTheme() {
  const next = currentTheme() === 'light' ? 'dark' : 'light'
  const override = next === systemTheme() ? null : next
  apply(override)
  try {
    if (override) {localStorage.setItem(key, override)}
    else {localStorage.removeItem(key)}
  } catch { /* Storage may be blocked; the current document still changes. */ }
}
