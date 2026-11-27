import { Collapsible } from '@base-ui/react/collapsible'
import * as stylex from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { buttonStyles } from './button'
import { cx, focusRing } from './styles'
import { size, space } from './tokens.stylex'

export interface DisclosureProps {
  trigger: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  triggerTestId?: string
  panelTestId?: string
}

const styles = stylex.create({
  root: {
    minWidth: 0,
  },
  trigger: {
    height: 'auto',
    minHeight: size.control,
    paddingBlock: space.sm,
    paddingInline: 0,
    borderWidth: 0,
    borderRadius: 0,
    backgroundColor: 'transparent',
    whiteSpace: 'normal',
  },
  panel: {
    minWidth: 0,
  },
})

export function Disclosure({ trigger, children, defaultOpen = false, triggerTestId, panelTestId }: DisclosureProps) {
  return (
    <Collapsible.Root defaultOpen={defaultOpen} {...stylex.props(styles.root)}>
      <Collapsible.Trigger
        data-testid={triggerTestId}
        className={cx(buttonStyles.base, buttonStyles.block, styles.trigger, focusRing.ring)}
      >
        {trigger}
      </Collapsible.Trigger>
      <Collapsible.Panel data-testid={panelTestId} {...stylex.props(styles.panel)}>
        {children}
      </Collapsible.Panel>
    </Collapsible.Root>
  )
}
