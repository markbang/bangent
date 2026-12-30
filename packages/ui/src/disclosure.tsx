import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible'
import { create, props as stylexProps } from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { buttonStyles } from './button'
import { cx, focusRing } from './styles'
import { breakpoint, color, pointer, radius, size, space } from './tokens.stylex'

export interface DisclosureProps {
  trigger: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  keepMounted?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Compact fit-content trigger instead of a full-width row. */
  inline?: boolean
  triggerTestId?: string
  panelTestId?: string
}

const styles = create({
  root: {
    minWidth: 0,
  },
  trigger: {
    height: 'auto',
    minHeight: { default: size.control, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    paddingBlock: space.xs,
    paddingInline: space.xs,
    borderWidth: 0,
    borderRadius: radius.sm,
    WebkitTapHighlightColor: 'transparent',
    backgroundColor: {
      default: 'transparent',
      ':hover:not(:active)': { default: 'transparent', '@media (hover: hover)': color.surface2 },
      ':active': color.surfacePressed,
    },
    whiteSpace: 'normal',
  },
  inlineTrigger: {
    width: 'fit-content',
    maxWidth: '100%',
    justifyContent: 'flex-start',
    textAlign: 'start',
    paddingInline: space.sm,
    marginInlineStart: `calc(${space.sm} * -1)`,
  },
  panel: {
    minWidth: 0,
  },
})

export function Disclosure({
  trigger,
  children,
  defaultOpen = false,
  keepMounted,
  open,
  onOpenChange,
  inline = false,
  triggerTestId,
  panelTestId,
}: DisclosureProps) {
  return (
    <Collapsible
      defaultOpen={defaultOpen}
      open={open}
      onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}
      {...stylexProps(styles.root)}
    >
      <CollapsibleTrigger
        data-testid={triggerTestId}
        className={cx(buttonStyles.base, inline ? styles.inlineTrigger : buttonStyles.block, styles.trigger, focusRing.ring)}
      >
        {trigger}
      </CollapsibleTrigger>
      <CollapsiblePanel keepMounted={keepMounted} data-testid={panelTestId} {...stylexProps(styles.panel)}>
        {children}
      </CollapsiblePanel>
    </Collapsible>
  )
}
