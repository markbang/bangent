import { answerEditText, parseViewProgram, sameViewValue, validCollection, validViewValue, viewText } from '@bangent/protocol'
import type { AnswerChange, ViewField, ViewNode, ViewValue } from '@bangent/protocol'
import { Button, CheckItem, Icon, SegmentedControl, TextInput } from '@bangent/ui'
import { border, breakpoint, color, radius, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useContext, useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useI18n } from '../i18n/locale'
import { CollectionInput } from './collection-input'
import { ReplyEditsContext } from './reply-edits'
import { displayValue, numberLimit, openUIRows } from './openui-program'

const styles = create({
  sheet: {
    padding: { default: space.lg, [breakpoint.compact]: space.md },
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: {
      default: color.hairline,
      '@supports (color: light-dark(currentColor, currentColor))': `light-dark(color-mix(in srgb, ${color.hairline} 75%, ${color.fieldEdge}), ${color.hairline})`,
    },
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    overflowWrap: 'anywhere',
  },
  title: {
    margin: 0,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    fontWeight: type.headingWeight,
    letterSpacing: type.headingTracking,
    textWrap: 'balance',
  },
  layout: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.lg, minWidth: 0 },
  row: { gridTemplateColumns: 'repeat(auto-fit, minmax(min(14rem, 100%), 1fr))', alignItems: 'start', gap: space.md },
  field: { gap: space.xs },
  number: { fontFamily: type.monoFont, fontVariantNumeric: 'tabular-nums' },
  label: { fontSize: type.captionSize, lineHeight: type.captionLineHeight, color: color.ink3 },
  action: {
    justifySelf: { default: 'end', [breakpoint.compact]: 'stretch' },
    whiteSpace: 'normal',
    WebkitTapHighlightColor: 'transparent',
    borderColor: { default: color.hairline, ':enabled': color.fieldEdge },
  },
  results: {
    paddingBlock: space.sm,
    paddingInline: space.md,
    backgroundColor: color.surface2,
    borderRadius: radius.sm,
    gap: space.xs,
  },
  checks: { gap: 0 },
  output: { margin: 0, fontVariantNumeric: 'tabular-nums' },
})

/** Consecutive results share one inset. Keep each field in program and keyboard order. */
function column<T extends { id: string; kind: string }>(items: Array<T>, layout: 'legacy' | 'root' | 'nested', render: (item: T) => ReactNode) {
  const children: Array<ReactNode> = []
  for (let index = 0; index < items.length;) {
    const item = items[index]
    const group = item.kind === 'Text' && layout !== 'nested' ? styles.results
      : item.kind === 'Checkbox' ? styles.checks
      : item.kind === 'Input' && layout === 'legacy' ? styles.row : null
    if (!group) {
      children.push(render(item))
      index++
      continue
    }
    const start = index
    while (items[index]?.kind === item.kind) {index++}
    children.push(<div key={item.id} {...props(styles.layout, group)}>
      {items.slice(start, index).map(render)}
    </div>)
  }
  return children
}

export default function OpenUIView({ program, version, answerId, streaming, fallback, unavailable }: {
  version: 1 | 2
  answerId?: string
  program: string
  streaming: boolean
  fallback: ReactNode
  unavailable: ReactNode
}) {
  if (version === 2) {return streaming ? fallback : <AnswerView program={program} answerId={answerId} fallback={fallback} unavailable={unavailable} />}
  return <LegacyView program={program} streaming={streaming} fallback={fallback} />
}

function inputValue(field: ViewField, raw: ViewValue) {
  return field.kind === 'Input' && field.type === 'number' ? (raw === '' ? null : Number(raw)) : raw
}

function AnswerView({ program, answerId, fallback, unavailable }: {
  program: string; answerId?: string; fallback: ReactNode; unavailable: ReactNode
}) {
  const view = useMemo(() => parseViewProgram(program), [program])
  const source = useId()
  const { t } = useI18n()
  const edits = useContext(ReplyEditsContext)
  const [inputs, setInputs] = useState(() => new Map<string, ViewValue>())
  const [errors, setErrors] = useState(() => new Set<string>())
  const current = answerId && edits?.current?.id === answerId ? edits.current : undefined
  const saved = useMemo(() => new Map(current?.values.map(item => [item.name, item.value])), [current])
  const [baseline, setBaseline] = useState(saved)
  // A commit may arrive after the user has edited the same field again.
  if (baseline !== saved) {
    setBaseline(saved)
    const retained = new Map(inputs)
    for (const field of view?.fields ?? []) {
      const raw = inputs.get(field.name)
      const next = saved.get(field.name) ?? field.initial
      const value = raw === undefined ? null : inputValue(field, raw)
      if (value !== null && !sameViewValue(next, baseline.get(field.name) ?? field.initial) && sameViewValue(value, next)) {
        retained.delete(field.name)
      }
    }
    setInputs(retained)
    setErrors(new Set([...errors].filter(name => retained.has(name))))
  }
  const collection = view?.fields.find(field => field.kind === 'Collection')
  if (collection && (!current?.revision || current.program !== program || !validCollection(saved.get(collection.name)))) {return unavailable}
  if (!view || !edits || (answerId !== undefined && (!current || current.program !== program))) {return fallback}
  const values = new Map<string, ViewValue | null>(saved)
  const changes: Array<AnswerChange> = []
  let invalid = false
  for (const field of view.fields) {
    const raw = inputs.get(field.name)
    if (raw === undefined) {continue}
    const value = inputValue(field, raw)
    if (value !== null && sameViewValue(value, saved.get(field.name) ?? field.initial)) {continue}
    if (value === null || !validViewValue(field, value)) {
      invalid = true
      values.set(field.name, null)
      continue
    }
    values.set(field.name, value)
    changes.push({ name: field.name, value })
  }
  const text = current && answerEditText(current, changes)
  const change = (name: string, value: ViewValue) => {
    if (edits.preview && edits.preview.answerEdit.id === current?.id) {edits.stage()}
    if (errors.has(name)) {
      const remaining = new Set(errors)
      remaining.delete(name)
      setErrors(remaining)
    }
    setInputs(new Map(inputs).set(name, value))
  }
  const render = (node: ViewNode): ReactNode => {
    switch (node.kind) {
      case 'Col': return <div key={node.id} {...props(styles.layout)}>{column(node.children, node === view.root ? 'root' : 'nested', render)}</div>
      case 'Row': return <div key={node.id} {...props(styles.layout, styles.row, node.children.every(child => child.kind === 'Text') && styles.results)}>
        {node.children.map(render)}
      </div>
      case 'Title': return <h3 key={node.id} {...props(styles.title)}>{node.label}</h3>
      case 'Text': return <p key={node.id} {...props(styles.output)}>{viewText(node, values)}</p>
      case 'Collection': {
        const items = inputs.get(node.name) ?? saved.get(node.name)
        const reviewing = edits.preview?.answerEdit.id === current?.id && edits.preview?.answerEdit.changes.some(item => item.name === node.name)
        return <CollectionInput key={node.id} label={node.label} value={Array.isArray(items) ? items : node.initial}
          draft={inputs.has(node.name)} reviewing={!!reviewing} onChange={next => change(node.name, next)} />
      }
      case 'Input':
        return <TextInput key={node.id} type={node.type} label={node.label} autoComplete="off" required style={node.type === 'number' && styles.number}
          maxLength={node.type === 'text' ? 160 : undefined} value={String(inputs.get(node.name) ?? saved.get(node.name) ?? node.initial)}
          error={errors.has(node.name) ? t(node.type === 'number' ? 'compose.invalidNumber' : 'compose.invalidText') : undefined}
          onBlur={() => { if (values.get(node.name) === null) {setErrors(new Set(errors).add(node.name))} }}
          onChange={event => change(node.name, event.currentTarget.value)} />
      case 'Checkbox':
        return <CheckItem key={node.id} label={node.label} lineThrough={node.lineThrough}
          checked={Boolean(inputs.get(node.name) ?? saved.get(node.name) ?? node.initial)} onChange={value => change(node.name, value)} />
      case 'RadioGroup': {
        const labelId = `${source}-${node.id}`
        return <div key={node.id} {...props(styles.layout, styles.field)}>
          <span id={labelId} {...props(styles.label)}>{node.label}</span>
          <SegmentedControl wrap labelledBy={labelId} options={node.options.map(value => ({ label: value, value }))}
            value={String(inputs.get(node.name) ?? saved.get(node.name) ?? node.initial)} onChange={value => change(node.name, value)} />
        </div>
      }
    }
  }
  return (
    <div data-testid="openui" aria-busy={false} {...props(styles.layout, styles.sheet)}>
      {render(view.root)}
      {current && <Button style={styles.action} disabled={edits.busy || invalid || !text || !!edits.preview}
        onClick={() => {if (text) {edits.stage({ text, answerEdit: { id: current.id, revision: current.revision, changes } })}}}>
        <Icon name="arrow-down" tone="inherit" />{t('compose.addEdits')}
      </Button>}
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
    <div data-testid="openui" aria-busy={streaming} {...props(styles.layout, styles.sheet)}>
      {column(rows, 'legacy', item => {
        switch (item.kind) {
          case 'Title': return <h3 key={item.id} {...props(styles.title)}>{item.label}</h3>
          case 'Text': return <p key={item.id} {...props(styles.output)}>{displayValue(item.value, numbers)}</p>
          case 'Input': return <TextInput key={item.id} type="number" style={styles.number} autoComplete="off" disabled={streaming} label={item.label}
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
