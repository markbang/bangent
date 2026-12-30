import { create, defaultMarker, props as stylexProps } from '@stylexjs/stylex'
import type { StyleXStyles } from '@stylexjs/stylex'
import type { ButtonHTMLAttributes, Ref } from 'react'
import { focusRing } from './styles'
import { border, breakpoint, color, pointer, radius, size, space, type } from './tokens.stylex'

export type ButtonVariant = 'fill' | 'line' | 'quiet' | 'iris'

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style'> {
  variant?: ButtonVariant
  /** Full-width row with start-aligned content, for lists. */
  block?: boolean
  /** Page-level layout for this button, applied after the variant styles. */
  style?: StyleXStyles
  ref?: Ref<HTMLButtonElement>
  'data-testid'?: string
}

export const buttonStyles = create({
  base: {
    WebkitTapHighlightColor: 'transparent',
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: size.iconGap,
    minWidth: { default: 0, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    minHeight: { default: size.control, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    paddingBlock: space.xs,
    paddingInline: space.lg,
    margin: 0,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: radius.md,
    backgroundColor: 'transparent',
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    fontWeight: type.controlWeight,
    whiteSpace: 'nowrap',
    cursor: 'pointer',
  },
  fill: {
    WebkitTapHighlightColor: 'transparent',
    backgroundColor: {
      default: color.ink,
      ':enabled:hover:not(:active)': { default: color.ink, '@media (hover: hover)': color.inkHover },
      ':enabled:active': color.inkHover,
      ':enabled:hover:active': { default: color.inkHover, '@media (hover: hover)': color.ink },
    },
    color: color.surface,
  },
  line: {
    backgroundColor: {
      default: color.surface,
      ':enabled:hover:not(:active)': { default: color.surface, '@media (hover: hover)': color.surface2 },
      ':enabled:active': color.surfacePressed,
    },
    borderColor: { default: color.hairline, '@media (prefers-contrast: more)': color.fieldEdge },
    color: color.ink,
  },
  quiet: {
    paddingInline: space.sm,
    backgroundColor: {
      default: 'transparent',
      ':enabled:hover:not(:active)': { default: 'transparent', '@media (hover: hover)': color.surface2 },
      ':enabled:active': color.surfacePressed,
    },
    color: color.ink2,
  },
  iris: {
    backgroundColor: { default: color.iris, ':enabled:hover': color.irisPressed, ':enabled:active': color.irisPressed },
    color: color.onIris,
  },
  block: {
    width: '100%',
    minWidth: 0,
    justifyContent: 'flex-start',
    textAlign: 'start',
  },
  current: {
    color: color.ink,
  },
  disabled: {
    cursor: 'default',
    backgroundColor: color.surface2,
    color: color.ink3,
  },
})

export function Button({ variant = 'line', block = false, type: buttonType = 'button', style, ...props }: ButtonProps) {
  return (
    <button
      // oxlint-disable-next-line react/button-has-type -- ButtonProps restricts this to native button types.
      type={buttonType}
      {...props}
      {...stylexProps(
        buttonStyles.base,
        buttonStyles[variant],
        block && buttonStyles.block,
        props['aria-current'] !== undefined && props['aria-current'] !== false && buttonStyles.current,
        props.disabled && buttonStyles.disabled,
        focusRing.ring,
        defaultMarker(),
        style,
      )}
    />
  )
}
