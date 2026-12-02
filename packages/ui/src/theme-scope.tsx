import { create, props as stylexProps } from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { color } from './tokens.stylex'

const styles = create({ scope: { minWidth: 0, backgroundColor: color.paper, color: color.ink } })

/** A local palette; overlays open in place, so they inherit it. */
export function ThemeScope({ mode, children }: { mode: 'light' | 'dark'; children: ReactNode }) {
  return <div data-theme={mode} {...stylexProps(styles.scope)}>{children}</div>
}
