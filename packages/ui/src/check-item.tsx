import { create, props } from '@stylexjs/stylex'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Icon } from './icons'
import { focusRing } from './styles'
import { border, color, radius, size, space } from './tokens.stylex'

const styles = create({
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    minWidth: 0,
    minHeight: size.touchTarget,
    padding: 0,
    borderStyle: 'none',
    backgroundColor: 'transparent',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    color: color.ink,
    textAlign: 'start',
    cursor: 'pointer',
    overflowWrap: 'anywhere',
  },
  box: {
    display: 'grid', placeItems: 'center', width: '1.125rem', height: '1.125rem', flexShrink: 0,
    borderWidth: border.hairline, borderStyle: 'solid', borderColor: color.fieldEdge, borderRadius: radius.sm,
    backgroundColor: color.surface, color: color.iris,
  },
  boxOnly: { justifyContent: 'center', minWidth: size.touchTarget, WebkitTapHighlightColor: 'transparent', cursor: { default: 'pointer', ':disabled': 'default' } },
  selected: { backgroundColor: color.iris, borderColor: color.iris, color: color.onIris },
  inactive: { borderColor: color.hairline },
  done: { color: color.ink2, textDecorationLine: 'line-through' },
})

export function CheckItem({ label, checked, lineThrough, hideLabel, describedBy, disabled, onChange }: {
  label: string
  checked: boolean
  lineThrough: boolean
  hideLabel?: boolean
  describedBy?: string
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <Checkbox checked={checked} disabled={disabled} aria-label={hideLabel ? label : undefined} aria-describedby={describedBy}
      onCheckedChange={value => onChange(value === true)} {...props(styles.row, hideLabel && styles.boxOnly, focusRing.ring)}>
      <span {...props(styles.box, hideLabel && checked && styles.selected, hideLabel && disabled && styles.inactive)}><CheckboxIndicator><Icon name="check" tone="inherit" /></CheckboxIndicator></span>
      {!hideLabel && <span {...props(checked && lineThrough && styles.done)}>{label}</span>}
    </Checkbox>
  )
}
