import { CheckItem, ChoiceSelect, RangeInput, SegmentedControl, TabGroup, Textarea, TextInput } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useId, useState } from 'react'
import { AnswerMedia } from '../chat/answer-media'
import type { SpecimenCopy } from './specimen'

const styles = create({
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.md },
  controls: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 12rem), 1fr))', gap: space.lg },
  label: { fontSize: type.captionSize, lineHeight: type.captionLineHeight, color: color.ink2, fontWeight: type.controlWeight },
})

const formats = ['bar', 'line', 'area', 'pie', 'donut'] as const

export function PrintRun({ copy }: { copy: SpecimenCopy }) {
  const id = useId()
  const [design, setDesign] = useState(0)
  const [copies, setCopies] = useState([6, 4, 7, 3, 5, 2])
  const [proofs, setProofs] = useState(false)
  const [format, setFormat] = useState('bar')
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const prints = Array.from<string>(copy.prints)
  const chart = <div {...props(styles.stack)}>
    <div {...props(styles.controls)}>
      <ChoiceSelect label={copy.design} value={prints[design]} options={prints} onChange={name => setDesign(prints.indexOf(name))} />
      <RangeInput label={copy.editions} min={1} max={10} step={1} stepLabel={copy.step} value={copies[design]}
        onChange={next => setCopies(current => current.map((count, i) => i === design ? next : count))} />
    </div>
    <CheckItem label={copy.proofs} checked={proofs} lineThrough={false} onChange={setProofs} />
    <span id={id} {...props(styles.label)}>{copy.format}</span>
    <SegmentedControl labelledBy={id} options={formats.map(value => ({ value, label: copy.chartTypes[value] }))}
      value={format} onChange={setFormat} wrap />
    <AnswerMedia values={new Map()} node={{
      id, kind: 'Chart', type: formats.find(value => value === format) ?? 'bar', label: title.trim() || copy.sheets,
      read: () => prints.map((name, i) => [name, copies[i] + Number(proofs)]),
    }} />
  </div>
  const details = <div {...props(styles.stack)}>
    <TextInput label={copy.titleLabel} value={title} placeholder={copy.sheets} maxLength={60} onChange={event => setTitle(event.target.value)} />
    <Textarea aria-label={copy.notes} value={notes} rows={3} placeholder={copy.noteHint} onChange={event => setNotes(event.target.value)} />
  </div>
  return <TabGroup label={copy.worksheet} items={[
    { id: 'chart', label: copy.chart, content: chart },
    { id: 'notes', label: copy.notes, content: details },
  ]} />
}
