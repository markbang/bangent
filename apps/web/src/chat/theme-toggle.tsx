import { IconButton } from '@bangent/ui'
import { useI18n } from '../i18n/locale'
import type { Translate } from '../i18n/translate'
import type { ThemeState } from '../theme/use-theme'

export type { ThemeState } from '../theme/use-theme'
export { useTheme } from '../theme/use-theme'

export const themeActionLabel = (next: ThemeState['next'], t: Translate) => t('theme.switch', { theme: t(next === 'dark' ? 'theme.dark' : 'theme.light') })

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
