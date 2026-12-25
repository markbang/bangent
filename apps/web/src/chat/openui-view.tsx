import { parseViewProgram, validViewValue, viewText } from '@bangent/protocol'
import type { ViewNode, ViewValue } from '@bangent/protocol'
import { Button, CheckItem, SegmentedControl, TextInput } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useContext, useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useI18n } from '../i18n/locale'
import { ReplyEditsContext } from './reply-edits'
import { displayValue, numberLimit, openUIRows } from './openui-program'

const styles = create({
  column: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm },
  title: { margin: 0, fontSize: type.headingSize, lineHeight: type.headingLineHeight, fontWeight: type.headingWeight },
  layout: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.md, minWidth: 0 },
  row: { gridTemplateColumns: 'repeat(auto-fit, minmax(min(14rem, 100%), 1fr))', alignItems: 'center' },
  field: { gap: space.xs },
  label: { fontSize: type.captionSize, lineHeight: type.captionLineHeight, color: color.ink3 },
  action: { justifySelf: 'start' },
  output: { margin: 0, fontVariantNumeric: 'tabular-nums' },
})

export default function OpenUIView({ program, version, streaming, fallback }: {
  version: 1 | 2
  program: string
  streaming: boolean
  fallback: ReactNode
}) {
  if (version === 2) {return streaming ? fallback : <AnswerView program={program} fallback={fallback} />}
  return <LegacyView program={program} streaming={streaming} fallback={fallback} />
}

function AnswerView({ program, fallback }: { program: string; fallback: ReactNode }) {
  const view = useMemo(() => parseViewProgram(program), [program])
  const source = useId()
  const { t } = useI18n()
  const edits = useContext(ReplyEditsContext)
  const [inputs, setInputs] = useState(() => new Map<string, string | boolean>())
  const [errors, setErrors] = useState(() => new Set<string>())
  if (!view || !edits) {return fallback}
  const values = new Map<string, ViewValue | null>()
  const changes: Array<string> = []
  let invalid = false
  for (const field of view.fields) {
    const raw = inputs.get(field.name)
    if (raw === undefined) {continue}
    const value = field.kind === 'Input' && field.type === 'number' ? (raw === '' ? null : Number(raw)) : raw
    if (value === field.initial) {continue}
    if (value === null || !validViewValue(field, value)) {
      invalid = true
      values.set(field.name, null)
      continue
    }
    values.set(field.name, value)
    const display = typeof value === 'boolean' ? t(value ? 'compose.checked' : 'compose.unchecked') : value
    changes.push(t('compose.editValue', { label: field.label, value: display }))
  }
  const change = (name: string, value: string | boolean) => {
    if (edits.preview?.source === source) {edits.stage()}
    if (errors.has(name)) {
      const remaining = new Set(errors)
      remaining.delete(name)
      setErrors(remaining)
    }
    setInputs(new Map(inputs).set(name, value))
  }
  const render = (node: ViewNode): ReactNode => {
    switch (node.kind) {
      case 'Col':
      case 'Row':
        return <div key={node.id} {...props(styles.layout, node.kind === 'Row' && styles.row)}>{node.children.map(render)}</div>
      case 'Title': return <h3 key={node.id} {...props(styles.title)}>{node.label}</h3>
      case 'Text': return <p key={node.id} {...props(styles.output)}>{viewText(node, values)}</p>
      case 'Input':
        return <TextInput key={node.id} type={node.type} label={node.label} autoComplete="off" required
          maxLength={node.type === 'text' ? 160 : undefined} value={String(inputs.get(node.name) ?? node.initial)}
          error={errors.has(node.name) ? t(node.type === 'number' ? 'compose.invalidNumber' : 'compose.invalidText') : undefined}
          onBlur={() => { if (values.get(node.name) === null) {setErrors(new Set(errors).add(node.name))} }}
          onChange={event => change(node.name, event.currentTarget.value)} />
      case 'Checkbox':
        return <CheckItem key={node.id} label={node.label} lineThrough={node.lineThrough}
          checked={Boolean(inputs.get(node.name) ?? node.initial)} onChange={value => change(node.name, value)} />
      case 'RadioGroup': {
        const labelId = `${source}-${node.id}`
        return <div key={node.id} {...props(styles.layout, styles.field)}>
          <span id={labelId} {...props(styles.label)}>{node.label}</span>
          <SegmentedControl wrap labelledBy={labelId} options={node.options.map(value => ({ label: value, value }))}
            value={String(inputs.get(node.name) ?? node.initial)} onChange={value => change(node.name, value)} />
        </div>
      }
    }
  }
  return (
    <div data-testid="openui" aria-busy={false} {...props(styles.layout)}>
      {render(view.root)}
      <Button style={styles.action} disabled={edits.disabled || invalid || !changes.length || !!edits.preview}
        onClick={() => edits.stage({ source, text: [t('compose.edits'), ...changes].join('\n') })}>
        {t('compose.addEdits')}
      </Button>
    </div>
  )
}

function LegacyView({ program, streaming, fallback }: { program: string; streaming: boolean; fallback: ReactNode }) {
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
