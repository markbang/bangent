import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import * as stylex from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { Button } from './button'
import { border, color, size, space, type } from './tokens.stylex'

export interface SheetProps {
  triggerLabel: string
  title: string
  closeLabel: string
  children?: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  testIds?: { trigger?: string; popup?: string; close?: string }
}

const styles = stylex.create({
  backdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: color.scrim,
  },
  popup: {
    position: 'fixed',
    insetBlock: 0,
    insetInlineEnd: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
    width: `min(${size.sheetWidth}, 100%)`,
    height: '100dvh',
    boxSizing: 'border-box',
    padding: space.xl,
    overflowY: 'auto',
    borderInlineStartWidth: border.hairline,
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: color.hairline,
    backgroundColor: color.paper,
    color: color.ink,
    outline: 'none',
  },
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

export function Sheet({ triggerLabel, title, closeLabel, children, open, onOpenChange, testIds = {} }: SheetProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}>
      <BaseDialog.Trigger render={<Button data-testid={testIds.trigger} />}>{triggerLabel}</BaseDialog.Trigger>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop {...stylex.props(styles.backdrop)} />
        <BaseDialog.Popup data-testid={testIds.popup} {...stylex.props(styles.popup)}>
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
