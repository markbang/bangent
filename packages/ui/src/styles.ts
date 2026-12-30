import { create, props as stylexProps } from '@stylexjs/stylex'
import type { StyleXStyles } from '@stylexjs/stylex'
import { border, breakpoint, color, focus, pointer, radius, shadow, size, space, type } from './tokens.stylex'

export const focusRing = create({
  ring: {
    outlineWidth: { default: 0, ':focus-visible': focus.width },
    outlineStyle: { default: 'none', ':focus-visible': 'solid' },
    outlineColor: { default: 'transparent', ':focus-visible': color.iris },
    outlineOffset: focus.offset,
  },
  field: {
    outlineWidth: focus.width,
    outlineStyle: { default: 'none', ':has(:is(input, textarea, select):focus-visible)': 'solid' },
    outlineColor: color.iris,
    outlineOffset: focus.offset,
  },
})

export const visuallyHidden = create({
  root: {
    position: 'absolute',
    width: border.hairline,
    height: border.hairline,
    padding: 0,
    margin: 0,
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
    borderWidth: 0,
  },
})

export const surface = create({
  popup: {
    minWidth: size.menuMinWidth,
    padding: space.xs,
    borderRadius: radius.lg,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    backgroundColor: color.surface,
    color: color.ink,
    boxShadow: shadow.menu,
    outline: 'none',
  },
  item: {
    WebkitTapHighlightColor: 'transparent',
    ':active': { backgroundColor: color.surfacePressed },
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.lg,
    minHeight: { default: 0, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    paddingBlock: space.sm,
    paddingInline: space.sm,
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    color: color.ink,
    borderRadius: radius.md,
    cursor: 'default',
    userSelect: 'none',
  },
  itemHighlighted: {
    backgroundColor: color.surface2,
    color: color.ink,
    borderInlineStartWidth: { default: 0, '@media (forced-colors: active)': border.rule },
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: 'Highlight',
  },
  itemDanger: {
    color: color.bad,
  },
  itemDisabled: { color: color.ink3 },
  kbd: {
    fontFamily: type.monoFont,
    fontSize: type.captionSize,
    color: color.ink3,
  },
  separator: {
    height: border.hairline,
    marginBlock: space.xs,
    backgroundColor: color.hairline,
  },
  field: {
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: { default: color.hairline, '@media (prefers-contrast: more)': color.fieldEdge },
    borderRadius: radius.md,
    backgroundColor: {
      default: color.surface2,
      ':not(:disabled):hover': { default: color.surface2, '@media (hover: hover)': color.surface },
      ':focus-within': color.surface,
    },
  },
  input: {
    WebkitTapHighlightColor: 'transparent',
    width: '100%',
    minWidth: 0,
    minHeight: { default: size.control, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    paddingBlock: space.sm,
    paddingInline: space.md,
    color: color.ink,
    fontFamily: type.font,
    fontSize: { default: type.controlSize, [breakpoint.compact]: 'max(1rem, 1em)', [breakpoint.stack]: 'max(1rem, 1em)' },
    lineHeight: type.controlLineHeight,
    '::placeholder': { color: color.ink3, opacity: 1 },
  },
  textarea: {
    display: 'block',
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box',
    minHeight: { default: size.control, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    maxHeight: size.composerMax,
    fieldSizing: 'content',
    resize: 'none',
    overflowX: 'hidden',
    overflowY: 'auto',
    overflowWrap: 'anywhere',
    margin: 0,
    paddingBlock: space.sm,
    paddingInline: space.md,
    color: color.ink,
    fontFamily: type.font,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    '::placeholder': { color: color.ink3, opacity: 1 },
  },
  embedded: {
    borderWidth: 0,
    backgroundColor: 'transparent',
    outlineStyle: 'none',
  },
  embeddedTextarea: {
    minHeight: { default: `calc(2lh + ${space.sm})`, [breakpoint.compact]: size.touchTarget },
    alignContent: { default: 'start', ':placeholder-shown': 'center' },
    maxHeight: `min(calc(6lh + ${space.sm}), 24dvh)`,
    paddingInline: space.xs,
    paddingBlock: space.xs,
    fontSize: `max(1rem, ${type.bodySize})`,
  },
  /** Keeps the focus ring above a popup that sits on the textarea's top edge. */
  textareaRaised: {
    position: 'relative',
    zIndex: 1,
  },
  label: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: type.controlWeight,
    color: color.ink2,
    WebkitTapHighlightColor: 'transparent',
  },
  iconButton: {
    WebkitTapHighlightColor: 'transparent',
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    width: { default: size.iconButton, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    height: { default: size.iconButton, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    padding: 0,
    margin: 0,
    borderWidth: 0,
    borderRadius: radius.md,
    backgroundColor: {
      default: 'transparent',
      ':not(:disabled):hover:not(:active)': { default: 'transparent', '@media (hover: hover)': color.surface2 },
      ':not(:disabled):active': color.surfacePressed,
    },
    color: { default: color.ink3, ':hover': color.ink, ':focus-visible': color.ink },
    fontFamily: type.font,
    fontSize: type.controlSize,
    cursor: 'pointer',
  },
})

export function cx(...styles: Array<StyleXStyles>): string {
  return stylexProps(...styles).className ?? ''
}
