import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import * as stylex from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { surface } from './styles'

export interface DialogProps {
  triggerLabel: string
  title: string
  description: string
  closeLabel: string
  children?: ReactNode
  testIds?: { trigger?: string; popup?: string; close?: string }
}

const styles = stylex.create({
  backdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(43, 38, 33, 0.35)',
  },
  viewport: {
    position: 'fixed',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  popup: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    width: 'min(420px, 100%)',
    padding: 20,
  },
  title: {
    margin: 0,
    fontSize: 18,
  },
  description: {
    margin: 0,
    color: '#5c5247',
  },
  actions: {
    display: 'flex',
    justifyContent: 'flex-end',
  },
})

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
      <BaseDialog.Trigger data-testid={testIds.trigger} {...stylex.props(surface.button)}>
        {triggerLabel}
      </BaseDialog.Trigger>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop {...stylex.props(styles.backdrop)} />
        <BaseDialog.Viewport {...stylex.props(styles.viewport)}>
          <BaseDialog.Popup data-testid={testIds.popup} {...stylex.props(surface.popup, styles.popup)}>
            <BaseDialog.Title {...stylex.props(styles.title)}>{title}</BaseDialog.Title>
            <BaseDialog.Description {...stylex.props(styles.description)}>
              {description}
            </BaseDialog.Description>
            {children}
            <div {...stylex.props(styles.actions)}>
              <BaseDialog.Close data-testid={testIds.close} {...stylex.props(surface.button)}>
                {closeLabel}
              </BaseDialog.Close>
            </div>
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}
