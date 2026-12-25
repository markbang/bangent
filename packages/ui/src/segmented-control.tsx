import { Radio, RadioGroup } from '@ui-sdk/react/radio'
import { create, props as stylexProps } from '@stylexjs/stylex'
import type { StyleXStyles } from '@stylexjs/stylex'
import { focusRing } from './styles'
import { border, breakpoint, color, pointer, radius, size, space, type } from './tokens.stylex'

export type SegmentedControlOption = { value: string; label: string }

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
    borderColor: color.fieldEdge,
    borderRadius: radius.md,
    backgroundColor: color.surface,
  },
  segment: {
    appearance: 'none',
    display: 'inline-flex',
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 0,
    minHeight: { default: size.control, [breakpoint.compact]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    margin: 0,
    paddingInline: space.md,
    borderWidth: 0,
    borderRadius: radius.sm,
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
  wrap: { flexWrap: 'wrap' },
  flexible: {
    flexBasis: 'auto',
    minWidth: size.touchTarget,
    maxWidth: '100%',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere',
  },
  unselected: {
    ':enabled:hover': { backgroundColor: color.surface2 },
    ':enabled:active': { backgroundColor: color.surfacePressed },
  },
  selected: {
    backgroundColor: color.ink,
    color: color.surface,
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
          {...stylexProps(styles.segment, wrap && styles.flexible, option.value !== value && styles.unselected, option.value === value && styles.selected, focusRing.ring)}
        >
          {option.label}
        </Radio>
      ))}
    </RadioGroup>
  )
}
