import { IconButton } from '@bangent/ui'
import { useEffect, useState } from 'react'

type Theme = 'light' | 'dark'

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>('light')
  useEffect(() => {
    if (document.documentElement.dataset.theme === 'dark') setTheme('dark')
  }, [])
  const next: Theme = theme === 'light' ? 'dark' : 'light'
  return (
    <IconButton
      data-testid="theme-toggle"
      label={`Switch to ${next} theme`}
      name={theme === 'light' ? 'sun' : 'moon'}
      onClick={() => {
        document.documentElement.dataset.theme = next
        setTheme(next)
      }}
    />
  )
}
