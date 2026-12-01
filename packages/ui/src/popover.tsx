import { Popover as BasePopover } from '@base-ui/react/popover'
import { props as stylexProps } from '@stylexjs/stylex'
import type { ReactElement, ReactNode } from 'react'
import { useSheetHost } from './sheet'
import { usePortalHost } from './theme-scope'
import { surface } from './styles'

export interface PopoverProps {
  /** The caller-rendered control that opens the panel; it names itself. */
  trigger: ReactElement
  /** Names the panel for assistive tech. */
  label: string
  children: ReactNode
  triggerTestId?: string
  popupTestId?: string
  align?: 'start' | 'end'
}

/** A small panel anchored to its trigger, closed by Escape or a tap outside. */
export function Popover({ trigger, label, children, triggerTestId, popupTestId, align = 'start' }: PopoverProps) {
  const sheetHost = useSheetHost()
  const portalHost = usePortalHost()
  const host = sheetHost ?? portalHost
  return (
    <BasePopover.Root>
      <BasePopover.Trigger data-testid={triggerTestId} render={trigger} />
      <BasePopover.Portal container={host}>
        <BasePopover.Positioner sideOffset={8} align={align}>
          <BasePopover.Popup data-testid={popupTestId} aria-label={label} {...stylexProps(surface.popup)}>
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  )
}
