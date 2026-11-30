import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { create, props as stylexProps } from '@stylexjs/stylex'
import { Icon } from './icons'
import { focusRing, surface } from './styles'
import { breakpoint, color, radius, size, space, type } from './tokens.stylex'

export type ChoiceListOption = { value: string; label: string }

export interface ChoiceListProps {
  /** The id of the visible heading that names the list. */
  labelledBy: string
  options: ReadonlyArray<ChoiceListOption>
  /** Nothing is checked while undefined. */
  value: string | undefined
  onChange: (value: string) => void
  /** Labels are machine ids, set in mono. */
  mono?: boolean
  testId?: string
}

const styles = create({
  group: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.lg,
    minWidth: 0,
    minHeight: { default: size.control, [breakpoint.compact]: size.touchTarget },
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderRadius: radius.sm,
    backgroundColor: { default: 'transparent', ':hover': color.surface2 },
    fontFamily: type.font,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    color: { default: color.ink2, ':hover': color.ink },
    cursor: 'pointer',
    userSelect: 'none',
  },
  mono: {
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.bodyLineHeight,
  },
  indicator: {
    display: 'inline-flex',
    color: color.iris,
  },
})

/** A radio group: both the check and its accessible state identify the selection. */
export function ChoiceList({ labelledBy, options, value, onChange, mono = false, testId }: ChoiceListProps) {
  return (
    <RadioGroup
      aria-labelledby={labelledBy}
      value={value ?? null}
      onValueChange={(next) => {
        if (typeof next === 'string') {onChange(next)}
      }}
      data-testid={testId}
      {...stylexProps(styles.group)}
    >
      {options.map((option) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          data-value={option.value}
          {...stylexProps(styles.row, option.value === value && surface.itemHighlighted, focusRing.ring)}
        >
          <span {...stylexProps(mono && styles.mono)}>{option.label}</span>
          <Radio.Indicator keepMounted={false} {...stylexProps(styles.indicator)}>
            <Icon name="check" tone="inherit" />
          </Radio.Indicator>
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}
