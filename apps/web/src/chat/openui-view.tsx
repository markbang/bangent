import { CheckItem, TextInput } from '@bangent/ui'
import { space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { displayValue, numberLimit, openUIRows } from './openui-program'

const styles = create({
  column: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm },
  title: { margin: 0, fontSize: type.headingSize, lineHeight: type.headingLineHeight, fontWeight: type.headingWeight },
  output: { margin: 0, fontVariantNumeric: 'tabular-nums' },
})

export default function OpenUIView({ program, streaming, fallback }: {
  program: string
  streaming: boolean
  fallback: ReactNode
}) {
  const rows = useMemo(() => openUIRows(program, streaming), [program, streaming])
  const [inputs, setInputs] = useState(() => new Map<string, string>())
  const [checks, setChecks] = useState(() => new Map<string, boolean>())
  if (!rows?.length) {return fallback}
  const numbers = new Map<string, number | null>()
  for (const item of rows) {
    if (item.kind !== 'Input') {continue}
    const raw = inputs.get(item.name) ?? String(item.initial)
    if (Math.abs(Number(raw)) <= numberLimit) {numbers.set(item.name, raw ? Number(raw) : null)}
  }
  return (
    <div data-testid="openui" aria-busy={streaming} {...props(styles.column)}>
      {rows.map(item => {
        switch (item.kind) {
          case 'Title': return <h3 key={item.id} {...props(styles.title)}>{item.label}</h3>
          case 'Text': return <p key={item.id} {...props(styles.output)}>{displayValue(item.value, numbers)}</p>
          case 'Input': return <TextInput key={item.id} type="number" autoComplete="off" disabled={streaming} label={item.label}
            value={inputs.get(item.name) ?? String(item.initial)}
            onChange={event => {
              const value = event.currentTarget.value
              if (value.length <= 24) {setInputs(new Map(inputs).set(item.name, value))}
            }} />
          case 'Checkbox': return <CheckItem key={item.id} label={item.label} lineThrough={item.lineThrough} disabled={streaming}
            checked={checks.get(item.name) ?? item.initial}
            onChange={value => setChecks(new Map(checks).set(item.name, value))} />
          default: return null
        }
      })}
    </div>
  )
}
