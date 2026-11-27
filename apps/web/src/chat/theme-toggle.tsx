import { Button } from '@bangent/ui'
import { useEffect, useState } from 'react'

type Theme = 'light' | 'dark'

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>('light')
  useEffect(() => {
    if (document.documentElement.dataset.theme === 'dark') setTheme('dark')
  }, [])
  const next: Theme = theme === 'light' ? 'dark' : 'light'
  return (
    <Button
      variant="quiet"
      data-testid="theme-toggle"
      aria-label={`Switch to ${next} theme`}
      onClick={() => {
        document.documentElement.dataset.theme = next
        setTheme(next)
      }}
    >
      {next === 'dark' ? 'Dark' : 'Light'}
    </Button>
  )
}
