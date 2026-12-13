import { Button, Dialog, Textarea } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n/locale'
import type { useUnsent } from './unsent'

const styles = create({
  list: { display: 'grid', gap: space.xl, padding: space.xs, margin: 0, listStyleType: 'none' },
  row: { display: 'grid', minWidth: 0, gap: space.sm },
  label: { fontSize: type.captionSize, lineHeight: type.captionLineHeight, color: color.ink2 },
  actions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  danger: { color: color.bad },
})

function Original({ text, number, discard }: { text: string; number: number; discard: () => void }) {
  const { t } = useI18n()
  const [confirm, setConfirm] = useState(false)
  const [feedback, setFeedback] = useState<{ copied: boolean }>()
  const status = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (feedback) {status.current?.scrollIntoView({ block: 'nearest' })}
  }, [feedback])
  const attempt = useRef(0)
  const label = t('unsent.message', { number })
  const copy = async () => {
    const current = ++attempt.current
    setFeedback(undefined)
    try {
      await navigator.clipboard.writeText(text)
      if (current === attempt.current) {setFeedback({ copied: true })}
    } catch {
      if (current === attempt.current) {setFeedback({ copied: false })}
    }
  }
  return (
    <li {...props(styles.row)}>
      <span {...props(styles.label)}>{label}</span>
      <Textarea aria-label={label} autoComplete="off" readOnly value={text} rows={3} />
      <div {...props(styles.actions)}>
        {confirm ? <>
          <Button onClick={() => setConfirm(false)}>{t('common.cancel')}</Button>
          <Button variant="quiet" style={styles.danger} onClick={discard}>{t('unsent.confirm')}</Button>
        </> : <>
          <Button onClick={() => void copy()}>{t('unsent.copy')}</Button>
          <Button variant="quiet" onClick={() => setConfirm(true)}>{t('unsent.discard')}</Button>
        </>}
        <span ref={status} role="status" {...props(styles.label, feedback?.copied === false && styles.danger)}>
          {feedback && t(feedback.copied ? 'files.copied' : 'transcript.copyFailed')}
        </span>
      </div>
    </li>
  )
}

export function UnsentDialog({ rows, discard }: Pick<ReturnType<typeof useUnsent>, 'rows' | 'discard'>) {
  const { t } = useI18n()
  const list = useRef<HTMLOListElement>(null)
  const remove = (id: number, index: number) => {
    const items = list.current?.children
    const adjacent = items?.[index + 1] ?? items?.[index - 1]
    adjacent?.querySelector('textarea')?.focus()
    discard(id)
  }
  return (
    <Dialog wide triggerLabel={t('unsent.label', { count: rows.length })} title={t('unsent.title')}
      description={t('unsent.lifetime')} closeLabel={t('common.close')}>
      <ol ref={list} {...props(styles.list)}>
        {rows.map((row, index) => <Original key={row.id} number={index + 1} text={row.text} discard={() => remove(row.id, index)} />)}
      </ol>
    </Dialog>
  )
}
