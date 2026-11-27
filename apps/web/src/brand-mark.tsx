import { size } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useSyncExternalStore } from 'react'

type Theme = 'light' | 'dark'

const styles = stylex.create({
  mark: {
    display: 'block',
    flexShrink: 0,
    width: size.mark,
    height: size.mark,
  },
  small: {
    width: size.markSmall,
    height: size.markSmall,
  },
})

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

const clientTheme = (): Theme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
const serverTheme = (): Theme => 'light'

export function BrandMark({ size: variant = 'default' }: { size?: 'default' | 'small' }) {
  const theme = useSyncExternalStore(subscribe, clientTheme, serverTheme)
  return <img alt="" src={theme === 'dark' ? '/mark-dark.svg' : '/mark.svg'} {...stylex.props(styles.mark, variant === 'small' && styles.small)} />
}
