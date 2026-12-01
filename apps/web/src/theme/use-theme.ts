import { useSyncExternalStore } from 'react'
import { currentTheme, setThemePreference, subscribeTheme, themePreference, toggleTheme } from '../appearance'
import type { Theme, ThemePreference } from '../appearance'

export interface ThemeState {
  theme: Theme
  preference: ThemePreference
  next: Theme
  toggle: () => void
  setPreference: (preference: ThemePreference) => void
}

const serverTheme = (): Theme => 'light'
const serverPreference = (): ThemePreference => 'system'

/** The document theme and the stored preference, shared by every control that shows or switches them. */
export function useTheme(): ThemeState {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, serverTheme)
  const preference = useSyncExternalStore(subscribeTheme, themePreference, serverPreference)
  return {
    theme,
    preference,
    next: theme === 'light' ? 'dark' : 'light',
    toggle: toggleTheme,
    setPreference: setThemePreference,
  }
}
