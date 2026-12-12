import { Button, Dialog, Textarea } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useRef, useState } from 'react'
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
  const [feedback, setFeedback] = useState<'copied' | 'failed'>()
  const attempt = useRef(0)
  const label = t('unsent.message', { number })
  const copy = async () => {
    const current = ++attempt.current
    setFeedback(undefined)
    try {
      await navigator.clipboard.writeText(text)
      if (current === attempt.current) {setFeedback('copied')}
    } catch {
      if (current === attempt.current) {setFeedback('failed')}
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
        <span role="status" {...props(styles.label, feedback === 'failed' && styles.danger)}>
          {feedback && t(feedback === 'copied' ? 'files.copied' : 'transcript.copyFailed')}
        </span>
      </div>
    </li>
  )
}

export function UnsentDialog({ rows, discard }: Pick<ReturnType<typeof useUnsent>, 'rows' | 'discard'>) {
  const { t } = useI18n()
  return (
    <Dialog wide triggerLabel={t('unsent.label', { count: rows.length })} title={t('unsent.title')}
      description={t('unsent.lifetime')} closeLabel={t('common.close')}>
      <ol {...props(styles.list)}>
        {rows.map((row, index) => <Original key={row.id} number={index + 1} text={row.text} discard={() => discard(row.id)} />)}
      </ol>
    </Dialog>
  )
}
