import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import * as stylex from '@stylexjs/stylex'
import type { ReactElement, ReactNode } from 'react'
import { usePortalHost } from './theme-scope'
import { Button } from './button'
import { border, color, size, space, type } from './tokens.stylex'

interface SheetBaseProps {
  side?: 'start' | 'end'
  title: string
  closeLabel: string
  children?: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  testIds?: { trigger?: string; popup?: string; close?: string }
}

export type SheetProps = SheetBaseProps & ({ triggerLabel: string; trigger?: never } | { trigger: ReactElement; triggerLabel?: never })

const styles = stylex.create({
  backdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: color.scrim,
  },
  popup: {
    position: 'fixed',
    insetBlock: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
    width: `min(${size.sheetWidth}, 100%)`,
    height: '100dvh',
    boxSizing: 'border-box',
    padding: space.xl,
    overflowY: 'auto',
    borderWidth: 0,
    borderStyle: 'solid',
    borderColor: color.hairline,
    backgroundColor: color.paper,
    color: color.ink,
    outline: 'none',
  },
  start: { insetInlineStart: 0, borderInlineEndWidth: border.hairline },
  end: { insetInlineEnd: 0, borderInlineStartWidth: border.hairline },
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
})

export function Sheet({ trigger, triggerLabel, side = 'end', title, closeLabel, children, open, onOpenChange, testIds = {} }: SheetProps) {
  const host = usePortalHost()
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}>
      <BaseDialog.Trigger data-testid={testIds.trigger} render={trigger ?? <Button>{triggerLabel}</Button>} />
      <BaseDialog.Portal container={host}>
        <BaseDialog.Backdrop {...stylex.props(styles.backdrop)} />
        <BaseDialog.Popup data-testid={testIds.popup} {...stylex.props(styles.popup, side === 'start' ? styles.start : styles.end)}>
          <div {...stylex.props(styles.header)}>
            <BaseDialog.Title {...stylex.props(styles.title)}>{title}</BaseDialog.Title>
            <BaseDialog.Close render={<Button variant="quiet" data-testid={testIds.close} />}>{closeLabel}</BaseDialog.Close>
          </div>
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}
