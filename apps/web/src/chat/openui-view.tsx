import { parseViewProgram, validCollection, validViewValue, viewText } from '@bangent/protocol'
import type { ViewField, ViewNode, ViewValue } from '@bangent/protocol'
import { Button, CheckItem, ChoiceSelect, Icon, RangeInput, SegmentedControl, Textarea, TextInput } from '@bangent/ui'
import { border, breakpoint, color, radius, shadow, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useContext, useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useI18n } from '../i18n/locale'
import { answerDraft, retainInputs } from './answer-draft'
import { RichAnswer } from './rich-answer'
import { CollectionInput } from './collection-input'
import { ReplyEditsContext } from './reply-edits'
import { displayValue, numberLimit, openUIRows } from './openui-program'

const styles = create({
  sheet: {
    padding: { default: space.lg, [breakpoint.compact]: space.md },
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    borderRadius: { default: radius.x3l, [breakpoint.compact]: radius.x2l },
    backgroundColor: color.surface,
    boxShadow: shadow.lift,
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
  error: { color: color.bad, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
  number: { fontFamily: type.monoFont, fontVariantNumeric: 'tabular-nums' },
  label: { fontSize: type.captionSize, lineHeight: type.captionLineHeight, fontWeight: type.controlWeight, color: color.ink2 },
  action: {
    justifySelf: { default: 'end', [breakpoint.compact]: 'stretch' },
    whiteSpace: 'normal',
    WebkitTapHighlightColor: 'transparent',
    borderColor: { default: 'transparent', ':enabled': color.hairline },
    transitionProperty: 'none',
  },
  results: {
    paddingBlock: space.sm,
    paddingInline: space.md,
    backgroundColor: color.surface2,
    borderRadius: radius.md,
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

function AnswerView({ program, answerId, fallback, unavailable }: {
  program: string; answerId?: string; fallback: ReactNode; unavailable: ReactNode
}) {
  const view = useMemo(() => parseViewProgram(program, 'rich'), [program])
  const source = useId()
  const { t } = useI18n()
  const edits = useContext(ReplyEditsContext)
  const [inputs, setInputs] = useState(() => new Map<string, ViewValue>())
  const [reset, setReset] = useState(0)
  const current = answerId && edits?.current?.id === answerId ? edits.current : undefined
  const saved = useMemo(() => new Map(current?.values.map(item => [item.name, item.value])), [current])
  const [baseline, setBaseline] = useState(saved)
  if (baseline !== saved) {
    setBaseline(saved)
    setInputs(retainInputs(view?.fields ?? [], inputs, baseline, saved))
  }
  const collection = view?.fields.find(field => field.kind === 'Collection')
  if (collection && (!current?.revision || current.program !== program || !validCollection(saved.get(collection.name)))) {return unavailable}
  if (!view || !edits || (answerId !== undefined && (!current || current.program !== program))) {return fallback}
  const rich = view.capability === 'rich'
  if (rich && (!current?.revision || current.values.length !== view.fields.length ||
    view.fields.some(field => !validViewValue(field, saved.get(field.name))))) {return fallback}
  const { values, ready, preview } = answerDraft(view.fields, inputs, saved)
  const change = (name: string, value: ViewValue) => {
    if (edits.preview && edits.preview.answerEdit.id === current?.id) {edits.stage()}
    setInputs(new Map(inputs).set(name, value))
  }
  const field = (node: ViewField): ReactNode => {
    const { name, label, id } = node
    const raw = inputs.get(name) ?? saved.get(name) ?? node.initial
    const invalid = values.get(name) === null
    const update = (next: ViewValue) => change(name, next)
    const labelId = `${source}-${id}`
    switch (node.kind) {
      case 'Collection': {
        const reviewing = edits.preview?.answerEdit.id === current?.id && edits.preview?.answerEdit.changes.some(item => item.name === name)
        return <CollectionInput key={`${id}:${reset}`} label={label} value={Array.isArray(raw) ? raw : node.initial}
          draft={inputs.has(name)} reviewing={!!reviewing} onChange={update} />
      }
      case 'Input':
        return <TextInput key={id} type={node.type} label={label} autoComplete="off" required={node.initial !== ''} style={node.type === 'number' && styles.number}
          maxLength={node.type === 'text' ? 160 : undefined} value={String(raw)}
          error={invalid ? t(node.type === 'number' ? 'compose.invalidNumber' : 'compose.invalidText') : undefined}
          onChange={event => update(event.currentTarget.value)} />
      case 'Checkbox':
        return <CheckItem key={id} label={label} lineThrough={node.lineThrough} checked={Boolean(raw)} onChange={update} />
      case 'RadioGroup': case 'SegmentedControl':
        return <div key={id} {...props(styles.layout, styles.field)}>
          <span id={labelId} {...props(styles.label)}>{label}</span>
          <SegmentedControl wrap labelledBy={labelId} options={node.options.map(value => ({ label: value, value }))}
            value={String(raw)} onChange={update} />
        </div>
      case 'Select': return <ChoiceSelect key={id} label={label} options={node.options} value={String(raw)} onChange={update} />
      case 'Slider': return <RangeInput key={id} label={label} min={node.min} max={node.max} step={node.step} unit={node.unit}
        stepLabel={t('answer.step', { step: node.step })} value={Number(raw)} onChange={update} />
      case 'DatePicker': return <TextInput key={id} label={label} type="date" autoComplete="off" required value={String(raw)}
        error={invalid ? t('answer.date') : undefined} onChange={event => update(event.currentTarget.value)} />
      case 'TextArea': return <div key={id} {...props(styles.layout, styles.field)}>
        <label htmlFor={labelId} {...props(styles.label)}>{label}</label>
        <Textarea id={labelId} aria-label={label} fit rows={2} value={String(raw)} autoComplete="off" aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${labelId}-error` : undefined} onChange={event => update(event.currentTarget.value)} />
        {invalid && <span id={`${labelId}-error`} role="status" {...props(styles.error)}>
          {t(String(raw).length > 2048 ? 'answer.tooLong' : 'compose.invalidText')}
        </span>}
      </div>
    }
  }
  const render = (node: ViewNode): ReactNode => {
    if ('name' in node) {return field(node)}
    switch (node.kind) {
      case 'Col': return <div key={node.id} {...props(styles.layout)}>{column(node.children, node === view.root ? 'root' : 'nested', render)}</div>
      case 'Row': return <div key={node.id} {...props(styles.layout, styles.row, node.children.every(child => child.kind === 'Text') && styles.results)}>
        {node.children.map(render)}
      </div>
      case 'Title': return <h3 key={node.id} {...props(styles.title)}>{node.label}</h3>
      case 'Text': return <p key={node.id} {...props(styles.output)}>{viewText(node, values)}</p>
      default: return null
    }
  }
  return (
    <div data-testid="openui" aria-busy={false} {...props(styles.layout, styles.sheet)}>
      {rich ? <RichAnswer root={view.root} values={values} field={field} change={(name, value) => {
        if (Array.isArray(value)) {setReset(reset + 1)}
        change(name, value)
      }} /> : render(view.root)}
      {current && <Button style={styles.action} disabled={edits.busy || !ready || !!edits.preview}
        onClick={() => {
          const next = preview(current)
          if (next) {edits.stage(next)}
        }}>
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
