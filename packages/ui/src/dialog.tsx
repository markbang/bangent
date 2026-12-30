import {
  Dialog as SdkDialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@ui-sdk/react/dialog'
import { create, defaultMarker, props as stylexProps } from '@stylexjs/stylex'
import type { StyleXStyles } from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { buttonStyles } from './button'
import { cx, focusRing } from './styles'
import { border, breakpoint, color, radius, shadow, size, space, type } from './tokens.stylex'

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
  /** Management and review: a bounded reading measure with a scrolling body. */
  panel?: boolean
  /** Layout of the scrollable area between a panel's title and actions. */
  panelBodyStyle?: StyleXStyles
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
  popup: {
    position: 'fixed',
    inset: 0,
    margin: 'auto',
    height: 'fit-content',
    maxHeight: `calc(100dvh - 2 * ${space.lg})`,
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
    width: `min(${size.dialogWidth}, calc(100% - 2 * ${space.lg}))`,
    padding: space.xl,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    borderRadius: radius.x4l,
    backgroundColor: color.surface,
    color: color.ink,
    boxShadow: shadow.dialog,
    outline: 'none',
  },
  panel: {
    width: `min(${size.readingMax}, calc(100% - 2 * ${space.lg}))`,
    maxWidth: '40rem',
    padding: { default: space.xl, [breakpoint.compact]: space.lg },
    borderRadius: { default: radius.x4l, [breakpoint.compact]: radius.x3l },
    overflowWrap: 'anywhere',
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  },
  panelBody: {
    margin: `calc(-1 * ${space.xs})`,
    padding: space.xs,
    flexShrink: { default: 1, '@media (max-height: 22rem)': 0 },
  },
  panelButton: { whiteSpace: 'normal', paddingInline: space.md },
  panelActions: { gap: space.sm, flexWrap: 'wrap' },
  wide: {
    width: `min(90vw, calc(100% - 2 * ${space.lg}))`,
    maxWidth: size.pageMax,
    boxSizing: 'border-box',
    borderWidth: 0,
    borderTopWidth: border.hairline,
    borderBottomWidth: border.hairline,
    borderRadius: 0,
    backgroundColor: color.paper,
    boxShadow: 'none',
  },
  fullScreen: { margin: 0, width: '100%', height: '100%', maxHeight: 'none', boxSizing: 'border-box', borderWidth: 0, borderRadius: 0, padding: space.lg },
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
const panelButtonClass = cx(buttonStyles.base, buttonStyles.line, styles.panelButton, focusRing.ring, defaultMarker())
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
  panel = false,
  panelBodyStyle,
  wide = false,
  fullScreen = false,
  triggerVariant = 'button',
}: DialogProps) {
  const buttonClass = panel ? panelButtonClass : triggerClass
  return (
    <SdkDialog open={open} onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}>
      {trigger !== undefined || triggerLabel !== undefined ? (
        <DialogTrigger
          data-testid={testIds.trigger}
          aria-label={trigger === undefined ? undefined : triggerLabel}
          className={triggerVariant === 'text' ? textTriggerClass : buttonClass}
        >
          {trigger ?? triggerLabel}
        </DialogTrigger>
      ) : null}
      <DialogBackdrop {...stylexProps(styles.backdrop)} />
      <DialogContent data-testid={testIds.popup} {...stylexProps(styles.popup, panel && styles.panel, wide && styles.wide, fullScreen && styles.fullScreen)}>
        <DialogTitle {...stylexProps(styles.title)}>{title}</DialogTitle>
        {description ? (
          <DialogDescription {...stylexProps(styles.description)}>{description}</DialogDescription>
        ) : null}
        {panel || wide || fullScreen ? <div {...stylexProps(styles.body, panel && styles.panelBody, panel && panelBodyStyle, fullScreen && styles.fullBody)}>{children}</div> : children}
        {closeLabel !== undefined || actions !== undefined ? (
          <div {...stylexProps(styles.actions, panel && styles.panelActions)}>
            {closeLabel !== undefined ? (
              <DialogClose data-testid={testIds.close} className={buttonClass}>
                {closeLabel}
              </DialogClose>
            ) : null}
            {actions}
          </div>
        ) : null}
      </DialogContent>
    </SdkDialog>
  )
}
