import { Popover as SdkPopover, PopoverContent, PopoverTrigger } from '@ui-sdk/react/popover'
import { props as stylexProps } from '@stylexjs/stylex'
import type { ReactElement, ReactNode } from 'react'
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
  return (
    <SdkPopover>
      <PopoverTrigger data-testid={triggerTestId} render={trigger} />
      <PopoverContent sideOffset={8} align={align} data-testid={popupTestId} aria-label={label} {...stylexProps(surface.popup)}>
        {children}
      </PopoverContent>
    </SdkPopover>
  )
}
