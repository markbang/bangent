import { IconButton } from '@bangent/ui'
import { useSyncExternalStore } from 'react'
import { currentTheme, subscribeTheme, toggleTheme } from '../appearance';
import type { Theme } from '../appearance';
import { useI18n } from '../i18n/locale'
import type { Translate } from '../i18n/translate'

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

const themeActionLabel = (next: Theme, t: Translate) => t('theme.switch', { theme: t(next === 'dark' ? 'theme.dark' : 'theme.light') })

export function ThemeToggle({ theme, next, toggle }: ThemeState) {
  const { t } = useI18n()
  return (
    <IconButton
      data-testid="theme-toggle"
      label={themeActionLabel(next, t)}
      name={theme === 'light' ? 'sun' : 'moon'}
      onClick={toggle}
    />
  )
}
