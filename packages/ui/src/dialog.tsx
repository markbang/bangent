import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import * as stylex from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { buttonStyles } from './button'
import { cx, focusRing } from './styles'
import { border, color, radius, shadow, size, space, type } from './tokens.stylex'

export interface DialogProps {
  triggerLabel: string
  title: string
  description?: string
  closeLabel: string
  children?: ReactNode
  testIds?: { trigger?: string; popup?: string; close?: string }
}

const styles = stylex.create({
  backdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: color.scrim,
  },
  viewport: {
    position: 'fixed',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
  },
  popup: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
    width: `min(${size.dialogWidth}, 100%)`,
    padding: space.xl,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    color: color.ink,
    boxShadow: shadow.dialog,
    outline: 'none',
  },
  title: {
    margin: 0,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    letterSpacing: type.headingTracking,
    fontWeight: type.headingWeight,
  },
  description: {
    margin: 0,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    color: color.ink2,
  },
  actions: {
    display: 'flex',
    justifyContent: 'flex-end',
  },
})

const triggerClass = cx(buttonStyles.base, buttonStyles.line, focusRing.ring)

export function Dialog({
  triggerLabel,
  title,
  description,
  closeLabel,
  children,
  testIds = {},
}: DialogProps) {
  return (
    <BaseDialog.Root>
      <BaseDialog.Trigger data-testid={testIds.trigger} className={triggerClass}>
        {triggerLabel}
      </BaseDialog.Trigger>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop {...stylex.props(styles.backdrop)} />
        <BaseDialog.Viewport {...stylex.props(styles.viewport)}>
          <BaseDialog.Popup data-testid={testIds.popup} {...stylex.props(styles.popup)}>
            <BaseDialog.Title {...stylex.props(styles.title)}>{title}</BaseDialog.Title>
            {description ? (
              <BaseDialog.Description {...stylex.props(styles.description)}>{description}</BaseDialog.Description>
            ) : null}
            {children}
            <div {...stylex.props(styles.actions)}>
              <BaseDialog.Close data-testid={testIds.close} className={triggerClass}>
                {closeLabel}
              </BaseDialog.Close>
            </div>
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}
