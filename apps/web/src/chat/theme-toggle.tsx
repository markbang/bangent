import { IconButton } from '@bangent/ui'
import { useSyncExternalStore } from 'react'
import { currentTheme, subscribeTheme, toggleTheme } from '../appearance';
import type { Theme } from '../appearance';

export interface ThemeState {
  theme: Theme
  next: Theme
  toggle: () => void
}

const serverTheme = (): Theme => 'light'

/** The document theme, shared by every control that shows or switches it. */
export function useTheme(): ThemeState {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, serverTheme)
  return { theme, next: theme === 'light' ? 'dark' : 'light', toggle: toggleTheme }
}

const themeActionLabel = (next: Theme) => `Switch to ${next} theme`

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
