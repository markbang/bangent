import { collectionLimit, sameViewValue, validCollection } from '@bangent/protocol'
import type { CollectionItem } from '@bangent/protocol'
import { Button, CheckItem, focusRing, Icon, IconButton, Textarea, visuallyHidden } from '@bangent/ui'
import { border, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n/locale'

const styles = create({
  group: { margin: 0, padding: 0, borderWidth: 0, minWidth: 0 },
  label: {
    maxWidth: '100%',
    padding: 0,
    marginBottom: space.sm,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    fontWeight: type.headingWeight,
    letterSpacing: type.headingTracking,
  },
  rows: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', marginInline: `calc(-1 * ${space.sm})` },
  row: {
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr) auto',
    alignItems: 'start',
    borderBlockEndWidth: border.hairline,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: color.hairline,
    borderRadius: { default: 0, ':focus-within': radius.sm },
    backgroundColor: { default: 'transparent', ':focus-within': color.irisWash },
  },
  field: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.xs },
  error: { color: color.bad, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
  action: {
    WebkitTapHighlightColor: 'transparent',
    backgroundColor: {
      default: 'transparent',
      ':enabled:hover': { default: 'transparent', '@media (hover: hover)': color.surface2 },
      ':enabled:active': color.surfacePressed,
    },
  },
  remove: { width: size.touchTarget, height: size.touchTarget },
  undo: { marginInlineStart: 'auto', color: color.iris },
  actions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm, marginBlockStart: space.sm },
  limit: { color: color.ink3, fontSize: type.captionSize },
})

type Row = CollectionItem & { key: string; invalid?: boolean }
type Editor = {
  rows: Array<Row>
  reviewed?: boolean
  removed?: { row: Row; index: number; last: boolean }
  restored?: number
}

const row = (item: CollectionItem = { text: '', checked: false }): Row => ({ ...item, key: crypto.randomUUID() })
const initial = (items: Array<CollectionItem>): Editor => ({ rows: items.length ? items.map(row) : [row()] })
const snapshot = (rows: Array<Row>) => rows.flatMap(({ text, checked }) => {
  const trimmed = text.trim()
  return trimmed ? [{ text: trimmed, checked }] : []
})

export function CollectionInput({ label, value, draft, reviewing, onChange }: {
  label: string
  value: Array<CollectionItem>
  draft: boolean
  reviewing: boolean
  onChange: (items: Array<CollectionItem>) => void
}) {
  const { t } = useI18n()
  const [editor, setEditor] = useState(() => initial(value))
  const { rows, removed, restored } = editor
  const full = rows.length >= collectionLimit
  const inputs = useRef(new Map<string, HTMLTextAreaElement>())
  const focus = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (focus.current) {inputs.current.get(focus.current)?.focus()}
    focus.current = undefined
  }, [rows])
  if (!sameViewValue(value, snapshot(rows))) {setEditor(initial(value))}
  else if (draft && reviewing && !editor.reviewed) {setEditor({ ...editor, reviewed: true })}
  else if (!draft && editor.reviewed) {
    // Only the exact reviewed rows settle. A later edit, even a blank row, clears reviewed.
    const confirmed = rows.flatMap(item => item.text.trim() ? [{ ...item, text: item.text.trim() }] : [])
    setEditor({ rows: confirmed.length ? confirmed : [row()] })
  }

  const update = (next: Array<Row>, target?: Row, undo?: Editor['removed'], restored?: number) => {
    focus.current = target?.key
    setEditor({ rows: next, removed: undo, restored })
    onChange(snapshot(next))
  }
  const add = () => {
    if (full) {return}
    const next = row()
    update([...rows, next], next)
  }
  const undo = () => {
    if (!removed) {return}
    const next = removed.last ? [] : [...rows]
    next.splice(removed.index, 0, removed.row)
    update(next, removed.row, undefined, removed.index + 1)
  }
  return <fieldset {...props(styles.group)} onCompositionStart={() => {if (editor.reviewed) {update(rows)}}}>
    <legend {...props(styles.label)}>{label}</legend>
    <div {...props(styles.rows)}>
      {rows.map((item, index) => {
        const number = index + 1
        const text = item.text.trim()
        const invalid = !!text && !validCollection([{ text, checked: item.checked }])
        const patch = (change: Partial<Row>) => rows.map(entry => entry === item ? { ...entry, ...change } : entry)
        const validate = () => {
          if (invalid) {setEditor({ ...editor, rows: patch({ invalid: true }) })}
        }
        return <div key={item.key} {...props(styles.row, focusRing.field)}>
          <span id={item.key} hidden>{text ? t('collection.description', { label, text }) : label}</span>
          <CheckItem hideLabel label={t('collection.check', { number })} describedBy={item.key} lineThrough={false} checked={item.checked}
            disabled={!text} onChange={checked => update(patch({ checked }))} />
          <div {...props(styles.field)}>
            <Textarea fit embedded aria-label={t('collection.item', { label, number })} autoComplete="off" value={item.text}
              placeholder={t('collection.empty', { number })}
              aria-invalid={item.invalid || undefined} aria-describedby={item.invalid ? `${item.key}-error` : undefined}
              ref={input => {
                if (input) {inputs.current.set(item.key, input)}
                else {inputs.current.delete(item.key)}
              }}
              onChange={event => {
                const next = event.currentTarget.value.replaceAll(/[\r\n]+/g, ' ')
                update(patch({ text: next, checked: !!next.trim() && item.checked, invalid: false }))
              }}
              onBlur={validate} enterKeyHint="next"
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {return}
                event.preventDefault()
                if (invalid) {validate()}
                else if (rows[number]) {inputs.current.get(rows[number].key)?.focus()}
                else if (text) {add()}
              }} />
            {item.invalid && <span id={`${item.key}-error`} role="status" {...props(styles.error)}>
              {t(text.length > 160 ? 'collection.tooLong' : 'compose.invalidText')}
            </span>}
          </div>
          <IconButton name="x" style={[styles.action, styles.remove]} label={t('collection.remove', { number })} onClick={() => {
            const last = rows.length === 1
            const next = last ? [row()] : rows.filter(entry => entry !== item)
            update(next, next[index] ?? next[index - 1], { row: item, index, last })
          }} />
        </div>
      })}
      <div {...props(styles.actions)}>
        {!full && <Button variant="quiet" style={styles.action} onClick={add}><Icon name="plus" tone="inherit" />{t('collection.add')}</Button>}
        <span role="status" {...props(full ? styles.limit : visuallyHidden.root)}>
          {full ? t('collection.limit', { count: collectionLimit })
            : removed ? t('collection.removed', { number: removed.index + 1 })
            : restored ? t('collection.restored', { number: restored }) : null}
        </span>
        {removed && <Button variant="quiet" style={[styles.action, styles.undo]} onClick={undo}>
          <Icon name="rotate-ccw" tone="inherit" />{t('common.undo')}
        </Button>}
      </div>
    </div>
  </fieldset>
}
