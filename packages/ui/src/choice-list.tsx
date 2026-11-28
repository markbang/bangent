import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import * as stylex from '@stylexjs/stylex'
import { Icon } from './icons'
import { focusRing } from './styles'
import { border, color, space, type } from './tokens.stylex'

export type ChoiceListOption = { value: string; label: string }

export interface ChoiceListProps {
  /** The id of the visible heading that names the list. */
  labelledBy: string
  options: readonly ChoiceListOption[]
  /** Nothing is checked while undefined. */
  value: string | undefined
  onChange: (value: string) => void
  /** Labels are machine ids, set in mono. */
  mono?: boolean
  testId?: string
}

const styles = stylex.create({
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
    paddingBlock: space.md,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    fontFamily: type.font,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    color: { default: color.ink2, ':hover': color.ink },
    cursor: 'pointer',
    userSelect: 'none',
  },
  checked: {
    color: color.ink,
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

/** One choice from a short list: a radio group of hairline rows, the checked one marked. */
export function ChoiceList({ labelledBy, options, value, onChange, mono = false, testId }: ChoiceListProps) {
  return (
    <RadioGroup
      aria-labelledby={labelledBy}
      value={value ?? null}
      onValueChange={(next) => {
        if (typeof next === 'string') onChange(next)
      }}
      data-testid={testId}
      {...stylex.props(styles.group)}
    >
      {options.map((option) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          data-value={option.value}
          {...stylex.props(styles.row, option.value === value && styles.checked, focusRing.ring)}
        >
          <span {...stylex.props(mono && styles.mono)}>{option.label}</span>
          <Radio.Indicator keepMounted={false} {...stylex.props(styles.indicator)}>
            <Icon name="check" tone="inherit" />
          </Radio.Indicator>
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}
