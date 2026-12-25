import { Button, CheckItem, TextInput } from '@bangent/ui'
import { space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useContext, useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useI18n } from '../i18n/locale'
import { ReplyEditsContext } from './reply-edits'
import { displayValue, numberLimit, openUIRows } from './openui-program'

const styles = create({
  column: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm },
  title: { margin: 0, fontSize: type.headingSize, lineHeight: type.headingLineHeight, fontWeight: type.headingWeight },
  action: { justifySelf: 'start' },
  output: { margin: 0, fontVariantNumeric: 'tabular-nums' },
})

export default function OpenUIView({ program, version, streaming, fallback }: {
  version: 1 | 2
  program: string
  streaming: boolean
  fallback: ReactNode
}) {
  const rows = useMemo(() => openUIRows(program, streaming, version), [program, streaming, version])
  const source = useId()
  const { t } = useI18n()
  const edits = useContext(ReplyEditsContext)
  const [inputs, setInputs] = useState(() => new Map<string, string>())
  const [checks, setChecks] = useState(() => new Map<string, boolean>())
  if (!rows?.length || (version === 2 && !edits)) {return fallback}
  const changes: Array<string> = []
  const numbers = new Map<string, number | null>()
  for (const item of rows) {
    if (item.kind === 'TextInput') {
      const value = inputs.get(item.name)
      if (value !== undefined && value !== item.initial) {
        changes.push(t('compose.editValue', { label: item.label, value: value.trim() ? value : t('compose.cleared') }))
      }
    }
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
          case 'TextInput': return <TextInput key={item.id} label={item.label} maxLength={160} autoComplete="off"
            value={inputs.get(item.name) ?? item.initial}
            onChange={event => {
              if (edits?.preview?.source === source) {edits.stage()}
              setInputs(new Map(inputs).set(item.name, event.currentTarget.value))
            }} />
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
      {version === 2 && edits && <Button style={styles.action} disabled={edits.disabled || !changes.length || !!edits.preview}
        onClick={() => edits.stage({ source, text: [t('compose.edits'), ...changes].join('\n') })}>
        {t('compose.addEdits')}
      </Button>}
    </div>
  )
}
