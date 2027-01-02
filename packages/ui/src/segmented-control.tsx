import { Radio, RadioGroup } from '@ui-sdk/react/radio'
import { create, props as stylexProps } from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import type { StyleXStyles } from '@stylexjs/stylex'
import { Icon } from './icons'
import { focusRing } from './styles'
import { border, breakpoint, color, pointer, radius, shadow, size, space, type } from './tokens.stylex'

export type SegmentedControlOption = { value: string; label: string; preview?: ReactNode }

export interface SegmentedControlProps {
  /** The id of the visible heading that names the control. */
  labelledBy: string
  options: ReadonlyArray<SegmentedControlOption>
  /** Nothing is selected while undefined. */
  value: string | undefined
  onChange: (value: string) => void
  testId?: string
  /** Let longer choices wrap onto additional lines on narrow screens. */
  wrap?: boolean
  /** Page-level width for the control, applied after the group styles. */
  style?: StyleXStyles
}

const styles = create({
  group: {
    display: 'flex',
    gap: space.xs,
    width: '100%',
    padding: space.xs,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: { default: color.hairline, '@media (prefers-contrast: more)': color.fieldEdge },
    borderRadius: radius.lg,
    backgroundColor: color.surface2,
  },
  segment: {
    WebkitTapHighlightColor: 'transparent',
    appearance: 'none',
    display: 'inline-flex',
    gap: space.xs,
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: size.touchTarget,
    minHeight: { default: size.control, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    margin: 0,
    paddingInline: space.xs,
    borderWidth: 0,
    borderRadius: radius.md,
    backgroundColor: 'transparent',
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    fontWeight: type.controlWeight,
    whiteSpace: 'nowrap',
    color: color.ink2,
    cursor: 'pointer',
    userSelect: 'none',
  },
  illustrated: { flexDirection: 'column', padding: { default: space.sm, [breakpoint.compact]: space.xs }, gap: space.sm },
  choice: { display: 'inline-flex', alignItems: 'center', gap: space.xs },
  wrap: { flexWrap: 'wrap' },
  flexible: {
    flexBasis: 'auto',
    paddingInline: space.md,
    maxWidth: '100%',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere',
  },
  unselected: {
    backgroundColor: {
      default: 'transparent',
      ':enabled:hover:not(:active)': { default: 'transparent', '@media (hover: hover)': color.surfacePressed },
      ':enabled:active': color.surfacePressed,
    },
  },
  selected: {
    backgroundColor: { default: color.surface, ':enabled:active': color.surfacePressed },
    boxShadow: shadow.lift,
    color: color.ink,
  },
  selectedWrapped: {
    textDecorationLine: 'underline',
    textUnderlineOffset: space.xs,
  },
})

/** A segmented control for a short, fixed set of mutually exclusive options. */
export function SegmentedControl({ labelledBy, options, value, onChange, testId, wrap, style }: SegmentedControlProps) {
  return (
    <RadioGroup
      aria-labelledby={labelledBy}
      value={value ?? null}
      onValueChange={(next) => {
        if (next !== null) {onChange(next)}
      }}
      data-testid={testId}
      {...stylexProps(styles.group, wrap && styles.wrap, style)}
    >
      {options.map((option) => (
        <Radio
          key={option.value}
          value={option.value}
          data-value={option.value}
          {...stylexProps(styles.segment, !!option.preview && styles.illustrated, wrap && styles.flexible, option.value === value ? [styles.selected, wrap && styles.selectedWrapped] : styles.unselected, focusRing.ring)}
        >
          {option.preview}
          <span {...stylexProps(styles.choice)}>
            {!wrap && option.value === value && <Icon name="check" tone="inherit" />}
            {option.label}
          </span>
        </Radio>
      ))}
    </RadioGroup>
  )
}
