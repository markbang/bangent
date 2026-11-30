import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from '@ui-sdk/react/drawer'
import { create } from '@stylexjs/stylex'
import { createContext, useContext, useRef } from 'react';
import type { ReactElement, ReactNode, RefObject } from 'react';
import { Button } from './button'
import { cx } from './styles'
import { border, color, size, space, type } from './tokens.stylex'

interface SheetBaseProps {
  side?: 'start' | 'end'
  title: string
  closeLabel: string
  children?: ReactNode
  /** Pinned below the scrolling body, for actions that belong to every page. */
  footer?: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  testIds?: { trigger?: string; popup?: string; close?: string }
}

export type SheetProps = SheetBaseProps & ({ triggerLabel: string; trigger?: never } | { trigger: ReactElement; triggerLabel?: never })

const SheetHost = createContext<RefObject<HTMLDivElement | null> | undefined>(undefined)

/** The element a popup opened inside a sheet should portal into, so the sheet's top layer cannot cover it. */
export const useSheetHost = () => useContext(SheetHost)

const styles = create({
  backdrop: {
    backgroundColor: color.scrim,
  },
  popup: {
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
    width: `min(${size.sheetWidth}, 100%)`,
    height: '100dvh',
    maxHeight: '100dvh',
    padding: space.xl,
    overflow: 'hidden',
    borderWidth: 0,
    borderStyle: 'solid',
    borderColor: color.hairline,
    backgroundColor: color.paper,
    color: color.ink,
    outline: 'none',
  },
  start: { borderInlineEndWidth: border.hairline },
  end: { borderInlineStartWidth: border.hairline },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.lg,
  },
  title: {
    margin: 0,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    letterSpacing: type.headingTracking,
    fontWeight: type.headingWeight,
  },
  content: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
    flexGrow: 1,
    minHeight: 0,
  },
  body: {
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  },
  footer: {
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
  },
})

export function Sheet({ trigger, triggerLabel, side = 'end', title, closeLabel, children, footer, open, onOpenChange, testIds = {} }: SheetProps) {
  const host = useRef<HTMLDivElement>(null)
  return (
    <Drawer side={side} open={open} onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined} preventEdgeSwipe>
      <DrawerTrigger data-testid={testIds.trigger} render={trigger ?? <Button>{triggerLabel}</Button>} />
      <DrawerBackdrop className={cx(styles.backdrop)} />
      <DrawerContent data-testid={testIds.popup} className={cx(styles.popup, side === 'start' ? styles.start : styles.end)}>
        <SheetHost value={host}>
          <div ref={host} className={cx(styles.content)}>
            <div className={cx(styles.header)}>
              <DrawerTitle className={cx(styles.title)}>{title}</DrawerTitle>
              <DrawerClose data-testid={testIds.close} render={<Button variant="quiet" />}>
                {closeLabel}
              </DrawerClose>
            </div>
            <div className={cx(styles.body)}>{children}</div>
            {footer === undefined ? null : <div className={cx(styles.footer)}>{footer}</div>}
          </div>
        </SheetHost>
      </DrawerContent>
    </Drawer>
  )
}
