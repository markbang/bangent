import { IconButton } from '@bangent/ui'
import { useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark'

export interface ThemeState {
  theme: Theme
  next: Theme
  toggle: () => void
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

const clientTheme = (): Theme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
const serverTheme = (): Theme => 'light'

/** The document theme, shared by every control that shows or switches it. */
export function useTheme(): ThemeState {
  const theme = useSyncExternalStore(subscribe, clientTheme, serverTheme)
  const next: Theme = theme === 'light' ? 'dark' : 'light'
  const toggle = () => {
    document.documentElement.dataset.theme = next
  }
  return { theme, next, toggle }
}

export const themeActionLabel = (next: Theme) => `Switch to ${next} theme`

export function ThemeToggle({ theme, next, toggle }: ThemeState) {
  return (
    <IconButton
      data-testid="theme-toggle"
      label={themeActionLabel(next)}
      name={theme === 'light' ? 'sun' : 'moon'}
      onClick={toggle}
    />
  )
}
