import * as stylex from '@stylexjs/stylex'
import { border, breakpoint, color, focus, radius, shadow, size, space, type } from './tokens.stylex'

export const focusRing = stylex.create({
  ring: {
    outlineWidth: { default: 0, ':focus-visible': focus.width },
    outlineStyle: { default: 'none', ':focus-visible': 'solid' },
    outlineColor: { default: 'transparent', ':focus-visible': color.iris },
    outlineOffset: focus.offset,
  },
})

export const visuallyHidden = stylex.create({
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

export const surface = stylex.create({
  popup: {
    minWidth: size.menuMinWidth,
    padding: space.xs,
    borderRadius: radius.md,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    backgroundColor: color.surface,
    color: color.ink,
    boxShadow: shadow.menu,
    outline: 'none',
  },
  item: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.lg,
    minHeight: { default: 0, [breakpoint.compact]: size.touchTarget },
    paddingBlock: space.sm,
    paddingInline: space.sm,
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    color: color.ink,
    borderBottomWidth: { default: border.hairline, ':last-child': 0 },
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    cursor: 'default',
    userSelect: 'none',
  },
  itemHighlighted: {
    backgroundColor: color.surface2,
    color: color.ink,
  },
  itemDanger: {
    color: color.bad,
  },
  itemDisabled: {
    opacity: 0.5,
  },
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
  input: {
    width: '100%',
    minHeight: { default: size.control, [breakpoint.compact]: size.touchTarget },
    paddingBlock: space.sm,
    paddingInline: 0,
    borderStyle: 'none',
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    borderRadius: 0,
    backgroundColor: 'transparent',
    color: color.ink,
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    '::placeholder': { color: color.ink3 },
  },
  textarea: {
    display: 'block',
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box',
    minHeight: { default: size.control, [breakpoint.compact]: size.touchTarget },
    maxHeight: size.composerMax,
    fieldSizing: 'content',
    resize: 'none',
    overflowX: 'hidden',
    overflowY: 'auto',
    overflowWrap: 'anywhere',
    margin: 0,
    paddingBlock: space.sm,
    paddingInline: 0,
    borderStyle: 'none',
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    borderRadius: 0,
    backgroundColor: 'transparent',
    color: color.ink,
    fontFamily: type.font,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    '::placeholder': { color: color.ink3 },
  },
  /** Keeps the focus ring above a popup that sits on the textarea's top edge. */
  textareaRaised: {
    position: 'relative',
    zIndex: 1,
  },
  label: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  iconButton: {
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    width: size.control,
    height: size.control,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: 'transparent',
    color: color.ink2,
    fontFamily: type.font,
    fontSize: type.controlSize,
    cursor: 'pointer',
  },
})

export function cx(...styles: stylex.StyleXStyles[]): string {
  return stylex.props(...styles).className ?? ''
}
