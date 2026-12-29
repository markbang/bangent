import { border, breakpoint, color, pointer, size, space, type } from '@bangent/ui/tokens.stylex'
import { create } from '@stylexjs/stylex'

export const page = create({
  entry: {
    margin: 0,
    backgroundColor: color.paper,
    fontFamily: type.font,
  },
  entryLink: {
    gap: space.md,
    color: color.ink,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
  },
  column: {
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    maxWidth: size.readingMax,
    marginInline: 'auto',
    paddingInline: { default: space.xl, [breakpoint.compact]: space.lg },
  },
  document: {
    paddingBlockStart: { default: `calc(${space.x3l} + env(safe-area-inset-top))`, [breakpoint.compact]: `calc(${space.xl} + env(safe-area-inset-top))` },
    paddingBlockEnd: { default: `calc(${space.x3l} + env(safe-area-inset-bottom))`, [breakpoint.compact]: `calc(${space.xl} + env(safe-area-inset-bottom))` },
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: { default: space.xl, [breakpoint.compact]: space.lg },
    paddingBottom: space.xl,
  },
  title: {
    margin: 0,
    marginInlineEnd: 'auto',
    fontSize: type.titleSize,
    lineHeight: type.titleLineHeight,
    letterSpacing: type.titleTracking,
    fontWeight: type.titleWeight,
  },
  link: {
    WebkitTapHighlightColor: 'transparent',
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: { default: size.control, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    paddingInline: space.xs,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    color: { default: color.iris, ':active': color.irisPressed },
    textDecorationLine: 'underline',
    textDecorationColor: 'currentColor',
    textDecorationThickness: { default: border.hairline, ':active': border.rule },
    textUnderlineOffset: space.xs,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: space.md,
    paddingBlock: space.xl,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  heading: {
    margin: 0,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    letterSpacing: type.headingTracking,
    fontWeight: type.headingWeight,
  },
  mono: {
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
  },
  /** A page's own status: the dot lattice, then what the page is waiting for. */
  loading: {
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    margin: 0,
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
  },
})
