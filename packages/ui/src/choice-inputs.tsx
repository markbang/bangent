import { create, props } from '@stylexjs/stylex'
import { Input } from '@ui-sdk/react/input'
import { useId } from 'react'
import { Icon } from './icons'
import { focusRing, surface } from './styles'
import { border, color, size, space, type } from './tokens.stylex'

const styles = create({
  field: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.xs, minWidth: 0 },
  line: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: space.sm },
  number: { fontFamily: type.monoFont, fontVariantNumeric: 'tabular-nums' },
  readout: { fontSize: type.headingSize, fontWeight: type.headingWeight, lineHeight: type.headingLineHeight },
  scale: { fontSize: type.captionSize, lineHeight: type.captionLineHeight, color: color.ink3 },
  track: {
    margin: 0, width: '100%', minWidth: 0,
    minHeight: size.touchTarget,
    accentColor: color.iris, cursor: 'pointer',
  },
  choice: { position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  select: {
    position: 'absolute', inset: `calc(-1 * ${border.hairline})`,
    width: `calc(100% + 2 * ${border.hairline})`, height: `calc(100% + 2 * ${border.hairline})`,
    opacity: 0, cursor: 'pointer', fontSize: type.headingSize,
  },
})

export function RangeInput({ label, value, min, max, step, unit, stepLabel, onChange }: {
  label: string; value: number; min: number; max: number; step: number; unit?: string; stepLabel: string
  onChange: (value: number) => void
}) {
  const id = useId()
  const text = unit ? `${value} ${unit}` : String(value)
  return <div {...props(styles.field)}>
    <div {...props(styles.line)}>
      <label htmlFor={id} {...props(surface.label)}>{label}</label>
      <span aria-hidden="true" {...props(styles.number, styles.readout)}>{text}</span>
    </div>
    <Input id={id} type="range" min={min} max={max} step={step} value={String(value)} aria-valuetext={text}
      aria-describedby={`${id}-step`} onChange={event => onChange(event.currentTarget.valueAsNumber)} {...props(styles.track, focusRing.ring)} />
    <div {...props(styles.line, styles.scale)}>
      <span aria-hidden="true" {...props(styles.number)}>{min}</span>
      <span id={`${id}-step`}>{stepLabel}</span>
      <span aria-hidden="true" {...props(styles.number)}>{max}</span>
    </div>
  </div>
}

/** Keep the OS picker and let the closed value wrap instead of cutting off the chosen option. */
export function ChoiceSelect({ label, value, options, onChange }: {
  label: string; value: string; options: ReadonlyArray<string>; onChange: (value: string) => void
}) {
  const id = useId()
  return <div {...props(styles.field)}>
    <label htmlFor={id} {...props(surface.label)}>{label}</label>
    <div {...props(surface.input, surface.field, styles.choice, focusRing.field)}>
      <span aria-hidden="true">{value}</span><Icon name="chevron-down" />
      <select id={id} autoComplete="off" value={value} onChange={event => onChange(event.currentTarget.value)} {...props(styles.select)}>
        {options.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
    </div>
  </div>
}
