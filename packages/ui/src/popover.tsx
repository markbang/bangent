import { Popover as SdkPopover, PopoverContent, PopoverTrigger } from '@ui-sdk/react/popover'
import { props as stylexProps } from '@stylexjs/stylex'
import type { StyleXStyles } from '@stylexjs/stylex'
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
  /** The panel's open state; it manages its own while this is undefined. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Page-level layout for the panel, applied after the surface styles. */
  style?: StyleXStyles
}

/** A small panel anchored to its trigger, closed by Escape or a tap outside. */
export function Popover({ trigger, label, children, triggerTestId, popupTestId, align = 'start', open, onOpenChange, style }: PopoverProps) {
  return (
    <SdkPopover open={open} onOpenChange={(next) => onOpenChange?.(next)}>
      <PopoverTrigger data-testid={triggerTestId} render={trigger} />
      <PopoverContent sideOffset={8} align={align} data-testid={popupTestId} aria-label={label} {...stylexProps(surface.popup, style)}>
        {children}
      </PopoverContent>
    </SdkPopover>
  )
}
