import { create, props as stylexProps } from '@stylexjs/stylex'
import { createContext, useContext, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { color } from './tokens.stylex'

const PortalHost = createContext<RefObject<HTMLDivElement | null> | undefined>(undefined)
export const usePortalHost = () => useContext(PortalHost)

const styles = create({ scope: { minWidth: 0, backgroundColor: color.paper, color: color.ink } })

/** Keep overlays inside a local palette; without a scope Base UI uses the document as usual. */
export function ThemeScope({ mode, children }: { mode: 'light' | 'dark'; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null)
  return (
    <PortalHost value={host}>
      <div ref={host} data-theme={mode} {...stylexProps(styles.scope)}>{children}</div>
    </PortalHost>
  )
}
