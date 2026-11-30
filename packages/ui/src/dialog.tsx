import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { create, defaultMarker, props as stylexProps } from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { buttonStyles } from './button'
import { usePortalHost } from './theme-scope'
import { cx, focusRing } from './styles'
import { border, color, radius, shadow, size, space, type } from './tokens.stylex'

export interface DialogProps {
  triggerLabel?: string
  /** Trigger content, such as an icon with text; defaults to `triggerLabel`. */
  trigger?: ReactNode
  /** Controlled open state; omit `triggerLabel` and `trigger` to open the dialog externally. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  title: string
  description?: string
  closeLabel?: string
  /** Extra action controls rendered beside the close button. */
  actions?: ReactNode
  children?: ReactNode
  testIds?: { trigger?: string; popup?: string; close?: string }
  /** Wide plain panel for long content: paper, top and bottom hairlines, the body scrolls inside it. */
  wide?: boolean
  fullScreen?: boolean
  /** `text` renders the trigger as a text action with an inline-start hairline. */
  triggerVariant?: 'button' | 'text'
}

const styles = create({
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
  wide: {
    width: 'min(90vw, 100%)',
    maxWidth: size.pageMax,
    maxHeight: '100%',
    boxSizing: 'border-box',
    borderWidth: 0,
    borderTopWidth: border.hairline,
    borderBottomWidth: border.hairline,
    borderRadius: 0,
    backgroundColor: color.paper,
    boxShadow: 'none',
  },
  fullScreen: { position: 'absolute', inset: 0, width: '100%', height: '100%', boxSizing: 'border-box', borderWidth: 0, borderRadius: 0, padding: space.lg },
  fullBody: { display: 'flex', flexDirection: 'column', flexGrow: 1, minHeight: 0 },
  textTrigger: {
    minHeight: 0,
    paddingBlock: space.xs,
    paddingInline: space.sm,
    borderWidth: 0,
    borderInlineStartWidth: border.hairline,
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: color.hairline,
    borderRadius: 0,
    backgroundColor: 'transparent',
    color: color.ink2,
  },
  body: {
    minHeight: 0,
    minWidth: 0,
    overflow: 'auto',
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

const triggerClass = cx(buttonStyles.base, buttonStyles.line, focusRing.ring, defaultMarker())
const textTriggerClass = cx(buttonStyles.base, styles.textTrigger, focusRing.ring, defaultMarker())

export function Dialog({
  triggerLabel,
  trigger,
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  actions,
  children,
  testIds = {},
  wide = false,
  fullScreen = false,
  triggerVariant = 'button',
}: DialogProps) {
  const host = usePortalHost()
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger !== undefined || triggerLabel !== undefined ? (
        <BaseDialog.Trigger
          data-testid={testIds.trigger}
          aria-label={trigger === undefined ? undefined : triggerLabel}
          className={triggerVariant === 'text' ? textTriggerClass : triggerClass}
        >
          {trigger ?? triggerLabel}
        </BaseDialog.Trigger>
      ) : null}
      <BaseDialog.Portal container={host}>
        <BaseDialog.Backdrop {...stylexProps(styles.backdrop)} />
        <BaseDialog.Viewport {...stylexProps(styles.viewport)}>
          <BaseDialog.Popup data-testid={testIds.popup} {...stylexProps(styles.popup, wide && styles.wide, fullScreen && styles.fullScreen)}>
            <BaseDialog.Title {...stylexProps(styles.title)}>{title}</BaseDialog.Title>
            {description ? (
              <BaseDialog.Description {...stylexProps(styles.description)}>{description}</BaseDialog.Description>
            ) : null}
            {wide || fullScreen ? <div {...stylexProps(styles.body, fullScreen && styles.fullBody)}>{children}</div> : children}
            {closeLabel !== undefined || actions !== undefined ? (
              <div {...stylexProps(styles.actions)}>
                {closeLabel !== undefined ? (
                  <BaseDialog.Close data-testid={testIds.close} className={triggerClass}>
                    {closeLabel}
                  </BaseDialog.Close>
                ) : null}
                {actions}
              </div>
            ) : null}
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}
